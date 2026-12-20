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
