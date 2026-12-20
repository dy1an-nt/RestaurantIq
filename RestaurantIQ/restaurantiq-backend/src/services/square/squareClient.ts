import { Client, Environment } from 'square';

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

export interface RefreshedSquareToken {
  accessToken: string;
  /** Square usually returns a refresh token on refresh; null when omitted. */
  refreshToken: string | null;
  /** ISO timestamp Square reports for the new access token's expiry; null if absent. */
  expiresAt: string | null;
}

/**
 * Refresh an expired Square access token using a stored refresh token via
 * Square's OAuth2 token endpoint (grant_type=refresh_token).
 *
 * Returns the new access token (+ rotated refresh token and expiry), or null if
 * a refresh isn't possible (mock mode, no refresh token, missing OAuth app
 * credentials, or Square rejects the request). Callers persist the result
 * encrypted and treat null as "integration disconnected — reconnect required".
 */
export const refreshAccessToken = async (
  refreshToken: string | null | undefined,
): Promise<RefreshedSquareToken | null> => {
  if (isMockMode() || !refreshToken) return null;

  const clientId = process.env.SQUARE_APPLICATION_ID ?? process.env.SQUARE_CLIENT_ID;
  const clientSecret = process.env.SQUARE_APPLICATION_SECRET ?? process.env.SQUARE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('[square] token refresh skipped — SQUARE_APPLICATION_ID/SECRET not configured');
    return null;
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
      return null;
    }

    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_at?: string;
    };
    if (!json.access_token) return null;

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresAt: json.expires_at ?? null,
    };
  } catch (err) {
    console.error('[square] token refresh error:', (err as Error).message);
    return null;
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
