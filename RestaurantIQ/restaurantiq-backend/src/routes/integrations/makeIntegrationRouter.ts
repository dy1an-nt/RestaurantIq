import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from '../../db';
import { authMiddleware } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { requireRestaurant } from '../../middleware/requireRestaurant';
import { ApiError } from '../../middleware/errorHandler';
import { decryptTokenSafe, encryptToken } from '../../lib/tokenCrypto';
import { syncIntegration } from '../../services/syncScheduler';
import { TokenProvider } from '../../services/ingestion/ensureFreshToken';

/**
 * Every column syncIntegration reads for either provider, so the manual /sync
 * resolves the restaurant row in the same query requireRestaurant already makes.
 */
const SYNC_CREDS_SELECT =
  'id, pos_connected, square_location_id, square_access_token, square_refresh_token, square_token_expires_at, delivery_connected, doordash_store_id, doordash_access_token, doordash_refresh_token, doordash_token_expires_at';

export interface IntegrationRouteConfig {
  /** The provider key syncIntegration and the sync tables use. */
  provider: 'square' | 'doordash';
  /** The provider's token columns and refresh call, shared with ingestion. */
  tokens: TokenProvider;
  /** Body field the client sends its external id in, e.g. `location_id`. */
  idField: string;
  /** restaurants column that stores that external id. */
  idColumn: string;
  isMockMode: () => boolean;
  /** Env var naming the provider environment shown by /status. */
  environmentEnv: string;
  /** Mount POST /disconnect. */
  supportsDisconnect: boolean;
  /**
   * Revoke the stored access token at the provider on /disconnect. Resolves
   * true only when the provider confirms it. Omit for a provider with no
   * revoke call.
   */
  revoke?: (accessToken: string) => Promise<boolean>;
}

/**
 * Router with /status, /connect, /sync and (when supportsDisconnect) /disconnect
 * for one provider. Every route is authenticated, and every write targets the
 * caller's own restaurant as resolved by requireRestaurant from the JWT; the
 * client sends no restaurant id, and a stray `restaurant_id` in a body is
 * stripped by the schema.
 */
export function makeIntegrationRouter(config: IntegrationRouteConfig): Router {
  const { provider, tokens, idField, idColumn, isMockMode, environmentEnv } = config;
  const { label, columns } = tokens;
  const returning = `id, ${idColumn}, ${columns.connected}`;

  // expires_in is coerced so a numeric string from the client is accepted.
  const connectSchema = z.object({
    [idField]: z.string().min(1),
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.coerce.number().int().positive().optional(),
  });

  const router = Router();
  router.use(authMiddleware);

  /**
   * GET /status: integration mode and environment. Operational metadata, so it
   * sits behind auth like the rest.
   */
  router.get('/status', (_req: Request, res: Response) => {
    res.json({
      data: { mock: isMockMode(), environment: process.env[environmentEnv] ?? 'sandbox' },
      error: null,
    });
  });

  /**
   * POST /connect: store the external id and the encrypted tokens on the
   * caller's restaurant. refresh_token and expires_in are optional and enable
   * the automatic refresh flow; sandbox tokens usually have neither.
   */
  router.post(
    '/connect',
    requireRestaurant(),
    validateBody(connectSchema),
    async (req: Request, res: Response) => {
      const body = req.body as Record<string, string | number | undefined>;

      const updates: Record<string, unknown> = {
        [idColumn]: body[idField],
        [columns.accessToken]: encryptToken(String(body.access_token)),
        [columns.connected]: true,
      };
      if (body.refresh_token) {
        updates[columns.refreshToken] = encryptToken(String(body.refresh_token));
      }
      if (body.expires_in) {
        updates[columns.expiresAt] = new Date(
          Date.now() + Number(body.expires_in) * 1000,
        ).toISOString();
      }

      const { data, error } = await supabase
        .from('restaurants')
        .update(updates)
        .eq('id', req.restaurantId!)
        .select(returning)
        .maybeSingle();

      if (error) throw new ApiError(500, `Failed to connect ${label}`, { cause: error });
      if (!data) throw new ApiError(404, 'Restaurant not found');

      return res.json({ data, error: null });
    },
  );

  if (config.supportsDisconnect) {
    const { revoke } = config;

    /**
     * POST /disconnect: clear the stored credentials, then revoke the token at
     * the provider when it supports that. Orders and summaries already ingested
     * stay in place.
     *
     * The local clear always happens and comes first: a user who asks to
     * disconnect is never left connected because the provider was down. When a
     * revoke is configured the response carries `revoked`, false if the
     * provider did not confirm it, so the UI can tell the user to remove the
     * app from the provider's dashboard.
     */
    router.post(
      '/disconnect',
      requireRestaurant(revoke ? `id, ${columns.accessToken}` : 'id'),
      async (req: Request, res: Response) => {
        const stored = req.restaurant?.[columns.accessToken];

        const { data, error } = await supabase
          .from('restaurants')
          .update({
            [idColumn]: null,
            [columns.accessToken]: null,
            [columns.refreshToken]: null,
            [columns.expiresAt]: null,
            [columns.connected]: false,
          })
          .eq('id', req.restaurantId!)
          .select(returning)
          .maybeSingle();

        if (error) throw new ApiError(500, `Failed to disconnect ${label}`, { cause: error });
        if (!data) throw new ApiError(404, 'Restaurant not found');

        if (!revoke) return res.json({ data, error: null });

        const revoked = await revokeStoredToken(revoke, stored);
        return res.json({ data: { ...(data as object), revoked }, error: null });
      },
    );
  }

  /**
   * POST /sync: a manual catalog and orders pull, through the same
   * syncIntegration path the scheduler uses, so it obeys the per-restaurant
   * lock and can never duplicate an in-flight scheduled run (409 instead).
   */
  router.post(
    '/sync',
    requireRestaurant(SYNC_CREDS_SELECT),
    async (req: Request, res: Response) => {
      const outcome = await syncIntegration(
        req.restaurant as unknown as Parameters<typeof syncIntegration>[0],
        provider,
        'manual',
      );

      if (outcome.skipped && outcome.reason === 'locked') {
        return res
          .status(409)
          .json({ data: null, error: 'A sync is already in progress for this integration.' });
      }
      if (outcome.skipped) {
        return res.status(409).json({
          data: null,
          error:
            outcome.reason === 'token_expired'
              ? `${label} access expired. Reconnect required.`
              : `${label} is not connected.`,
        });
      }
      if (!outcome.ok) {
        return res.status(502).json({ data: null, error: outcome.error ?? `${label} sync failed` });
      }

      return res.json({
        data: {
          ok: true,
          mock: isMockMode(),
          catalogCount: outcome.catalogCount ?? 0,
          orderCount: outcome.orderCount ?? 0,
        },
        error: null,
      });
    },
  );

  return router;
}

/**
 * Revoke a stored (encrypted) access token. Nothing stored means nothing to
 * revoke. A value no configured key can decrypt cannot be sent to the
 * provider, so it counts as not revoked. A revoke that throws also counts as
 * not revoked: the credentials are already cleared, so the disconnect itself
 * succeeded and must not answer 500.
 */
const revokeStoredToken = async (
  revoke: (accessToken: string) => Promise<boolean>,
  stored: unknown,
): Promise<boolean> => {
  if (typeof stored !== 'string' || stored.length === 0) return true;
  let accessToken: string;
  try {
    accessToken = decryptTokenSafe(stored);
  } catch {
    return false;
  }
  try {
    return await revoke(accessToken);
  } catch {
    return false;
  }
};
