import { Client, Environment } from 'square';
import { classifyRefreshFailure, RefreshResult } from '../ingestion/tokenRefresh';

/**
 * Build a Square SDK client.
 *
 * Two modes:
 *  - Per-restaurant: pass `accessToken` (token stored on the restaurant row after /connect).
 *  - Global/dev: omit `accessToken` and we fall back to SQUARE_ACCESS_TOKEN env var.
 *
 * SQUARE_ENVIRONMENT controls sandbox vs production. Defaults to sandbox.
 */
export interface SquareClientOptions {
  accessToken?: string | null;
}

export const isMockMode = (): boolean =>
  process.env.USE_MOCK === 'true' || process.env.USE_MOCK === '1';

export const getSquareClient = ({ accessToken }: SquareClientOptions = {}): Client => {
  const token = accessToken ?? process.env.SQUARE_ACCESS_TOKEN;
  if (!token) {
    throw new Error(
      'No Square access token. Provide one via /api/integrations/square/connect or set SQUARE_ACCESS_TOKEN.',
    );
  }

  const envName = (process.env.SQUARE_ENVIRONMENT ?? 'sandbox').toLowerCase();
  const environment = envName === 'production' ? Environment.Production : Environment.Sandbox;

  return new Client({
    accessToken: token,
    environment,
    userAgentDetail: 'RestaurantIQ/1.0',
  });
};

/** Square OAuth API version pinned for the token endpoint. */
const SQUARE_VERSION = process.env.SQUARE_VERSION ?? '2024-06-04';

/** Resolve the Square OAuth base URL from the configured environment. */
const getOAuthBaseUrl = (): string => {
  if (process.env.SQUARE_OAUTH_BASE_URL) return process.env.SQUARE_OAUTH_BASE_URL;
  const envName = (process.env.SQUARE_ENVIRONMENT ?? 'sandbox').toLowerCase();
  return envName === 'production'
    ? 'https://connect.squareup.com'
    : 'https://connect.squareupsandbox.com';
};

/**
 * Refresh an expired Square access token using a stored refresh token via
 * Square's OAuth2 token endpoint (grant_type=refresh_token).
 *
 * `refused` means Square rejected the refresh token or none is stored, so the
 * customer must reconnect. Everything that says nothing about the grant is
 * `unavailable`: mock mode, missing or rejected OAuth app credentials, a network
 * error, a 5xx or 429, or a malformed success body. See RefreshResult.
 */
export const refreshAccessToken = async (
  refreshToken: string | null | undefined,
): Promise<RefreshResult> => {
  if (isMockMode()) return { outcome: 'unavailable', cause: 'config' };
  if (!refreshToken) return { outcome: 'refused' };

  const clientId = process.env.SQUARE_APPLICATION_ID ?? process.env.SQUARE_CLIENT_ID;
  const clientSecret = process.env.SQUARE_APPLICATION_SECRET ?? process.env.SQUARE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('[square] token refresh skipped, SQUARE_APPLICATION_ID/SECRET not configured');
    return { outcome: 'unavailable', cause: 'config' };
  }

  try {
    const res = await fetch(`${getOAuthBaseUrl()}/oauth2/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Square-Version': SQUARE_VERSION,
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    });

    if (!res.ok) {
      console.error(`[square] token refresh failed: ${res.status}`);
      return classifyRefreshFailure(res);
    }

    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: string;
    };
    if (!json.access_token) {
      console.error('[square] token refresh response had no access_token');
      return { outcome: 'unavailable', cause: 'provider' };
    }

    return {
      outcome: 'refreshed',
      token: {
        accessToken: json.access_token,
        refreshToken: json.refresh_token ?? null,
        expiresAt: json.expires_at ?? null,
      },
    };
  } catch (err) {
    console.error('[square] token refresh error:', (err as Error).message);
    return { outcome: 'unavailable', cause: 'provider' };
  }
};

/**
 * Revoke a restaurant's access token at Square via its OAuth2 revoke endpoint,
 * so a disconnected restaurant's token stops working at Square too, not just
 * here.
 *
 * revoke_only_access_token is set because by default Square revokes every
 * token our app holds for that seller, and two restaurants can be connected to
 * the same Square seller. One tenant's disconnect must not cut off another.
 * The refresh token is deleted on our side, so it stays unusable.
 *
 * Returns true only when Square confirms the revoke. Mock mode, missing OAuth
 * app credentials, a network error or a non-OK answer return false; the caller
 * decides what a failed revoke means for the user.
 */
const REVOKE_TIMEOUT_MS = 10_000;

export const revokeAccessToken = async (accessToken: string): Promise<boolean> => {
  if (isMockMode()) return false;

  const clientId = process.env.SQUARE_APPLICATION_ID ?? process.env.SQUARE_CLIENT_ID;
  const clientSecret = process.env.SQUARE_APPLICATION_SECRET ?? process.env.SQUARE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('[square] token revoke skipped, SQUARE_APPLICATION_ID/SECRET not configured');
    return false;
  }

  try {
    const res = await fetch(`${getOAuthBaseUrl()}/oauth2/revoke`, {
      method: 'POST',
      headers: {
        Authorization: `Client ${clientSecret}`,
        'Content-Type': 'application/json',
        'Square-Version': SQUARE_VERSION,
      },
      body: JSON.stringify({
        client_id: clientId,
        access_token: accessToken,
        revoke_only_access_token: true,
      }),
      // The disconnect response waits on this call, so a stalled Square must
      // not hold it open.
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[square] token revoke failed: ${res.status}`);
      return false;
    }
    const json = (await res.json()) as { success?: boolean };
    return json.success === true;
  } catch (err) {
    console.error('[square] token revoke error:', (err as Error).message);
    return false;
  }
};
