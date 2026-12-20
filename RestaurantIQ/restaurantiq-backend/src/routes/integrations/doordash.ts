import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from '../../db';
import { authMiddleware } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { requireRestaurant, requireRestaurantMatch } from '../../middleware/requireRestaurant';
import { ApiError } from '../../middleware/errorHandler';
import { isMockMode } from '../../services/doordash/doordashClient';
import { encryptToken } from '../../lib/tokenCrypto';
import { syncIntegration } from '../../services/syncScheduler';

const DOORDASH_CREDS_SELECT =
  'id, pos_connected, square_location_id, square_access_token, square_refresh_token, square_token_expires_at, delivery_connected, doordash_store_id, doordash_access_token, doordash_refresh_token, doordash_token_expires_at';

// Connect persists the DoorDash store id + (encrypted) tokens; expires_in is
// coerced so a numeric string is accepted as before. Disconnect and sync only
// need the tenant's restaurant_id.
const connectSchema = z.object({
  restaurant_id: z.string().min(1),
  store_id: z.string().min(1),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().int().positive().optional(),
});

const restaurantIdSchema = z.object({ restaurant_id: z.string().min(1) });

const router = Router();

router.use(authMiddleware);

// The client still sends restaurant_id in the body. Resolve the caller's own
// restaurant and 404 unless the two match, before any handler runs.
const matchBody = requireRestaurantMatch(
  (req) => (req.body as { restaurant_id?: unknown }).restaurant_id,
);
const ownRestaurant = [requireRestaurant(), matchBody];

/**
 * GET /api/integrations/doordash/status
 * Quick health probe — mirrors the Square status endpoint. Authenticated: it
 * exposes integration mode/environment (operational metadata), so it sits
 * behind auth with the rest of the integration routes.
 */
router.get('/status', (_req: Request, res: Response) => {
  res.json({
    data: {
      mock: isMockMode(),
      environment: process.env.DOORDASH_ENVIRONMENT ?? 'sandbox',
    },
    error: null,
  });
});

/**
 * POST /api/integrations/doordash/connect
 * Body: { restaurant_id, store_id, access_token, refresh_token?, expires_in? }
 *
 * Persists the DoorDash store id + encrypted OAuth tokens onto the restaurant
 * row, exactly as the Square connect persists square_location_id +
 * square_access_token. Tokens are AES-GCM encrypted at rest (lib/tokenCrypto).
 * refresh_token / expires_in are optional and enable the proactive refresh flow.
 */
router.post('/connect', validateBody(connectSchema), ...ownRestaurant, async (req: Request, res: Response) => {
  const { store_id, access_token, refresh_token, expires_in } =
    req.body as z.infer<typeof connectSchema>;

  const updates: Record<string, unknown> = {
    doordash_store_id: store_id,
    doordash_access_token: encryptToken(access_token),
    delivery_connected: true,
  };
  if (refresh_token) updates.doordash_refresh_token = encryptToken(refresh_token);
  if (expires_in) {
    updates.doordash_token_expires_at = new Date(
      Date.now() + Number(expires_in) * 1000,
    ).toISOString();
  }

  const { data, error } = await supabase
    .from('restaurants')
    .update(updates)
    .eq('id', req.restaurantId!)
    .select('id, doordash_store_id, delivery_connected')
    .maybeSingle();

  if (error) throw new ApiError(500, 'Failed to connect DoorDash', { cause: error });
  if (!data) throw new ApiError(404, 'Restaurant not found');

  return res.json({ data, error: null });
});

/**
 * POST /api/integrations/doordash/disconnect
 * Body: { restaurant_id }
 *
 * Clears stored DoorDash credentials. (Square has no disconnect yet, but the
 * sprint's connect/disconnect UI mirror needs a backing endpoint.) Existing
 * DoorDash orders/summaries are intentionally left in place.
 */
router.post('/disconnect', validateBody(restaurantIdSchema), ...ownRestaurant, async (req: Request, res: Response) => {
  const { data, error } = await supabase
    .from('restaurants')
    .update({
      doordash_store_id: null,
      doordash_access_token: null,
      doordash_refresh_token: null,
      doordash_token_expires_at: null,
      delivery_connected: false,
    })
    .eq('id', req.restaurantId!)
    .select('id, doordash_store_id, delivery_connected')
    .maybeSingle();

  if (error) throw new ApiError(500, 'Failed to disconnect DoorDash', { cause: error });
  if (!data) throw new ApiError(404, 'Restaurant not found');

  return res.json({ data, error: null });
});

/**
 * POST /api/integrations/doordash/sync
 * Body: { restaurant_id }
 *
 * Manually triggers a catalog + orders pull. Routed through the SHARED
 * syncIntegration path (services/syncScheduler) so a manual press obeys the same
 * per-restaurant lock and status bookkeeping as the scheduler — it can never
 * duplicate an in-flight scheduled run (returns 409 instead).
 */
router.post(
  '/sync',
  validateBody(restaurantIdSchema),
  requireRestaurant(DOORDASH_CREDS_SELECT),
  matchBody,
  async (req: Request, res: Response) => {
  const outcome = await syncIntegration(req.restaurant as unknown as Parameters<typeof syncIntegration>[0], 'doordash', 'manual');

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
          ? 'DoorDash access expired — reconnect required.'
          : 'DoorDash is not connected.',
    });
  }
  if (!outcome.ok) {
    return res.status(502).json({ data: null, error: outcome.error ?? 'DoorDash sync failed' });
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
});

export default router;
