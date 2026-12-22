/**
 * The contract between a provider's OAuth refresh call and ensureFreshToken.
 * It has no imports so the provider clients can use it without loading the
 * database client.
 */

export interface RefreshedToken {
  accessToken: string;
  /** A rotated refresh token, or null/absent when the provider keeps the old one. */
  refreshToken?: string | null;
  /** ISO expiry of the new access token, or null when the provider omits it. */
  expiresAt: string | null;
}

/**
 * What a provider's refresh call came back with. The failures need different
 * handling, so they stay distinct:
 *  - refused: the provider rejected the refresh token (or none is stored).
 *    Only the customer can fix this, by reconnecting.
 *  - unavailable: the tenant's grant may be fine, so the integration stays
 *    connected and the sync retries. `cause` says whose problem it is:
 *    'provider' for a network error, 5xx, 408, 429 or malformed success body;
 *    'config' when our OAuth app credentials are missing or the provider
 *    rejected them. Disconnecting every tenant over our own config is the
 *    wrong outcome, so config errors never count as refused.
 */
export type UnavailableCause = 'provider' | 'config';

export type RefreshResult =
  | { outcome: 'refreshed'; token: RefreshedToken }
  | { outcome: 'refused' }
  | { outcome: 'unavailable'; cause: UnavailableCause };

/** RFC 6749 section 5.2 error codes that blame the client app, not the grant. */
const CLIENT_ERRORS = new Set(['invalid_client', 'unauthorized_client']);

/**
 * Classify a non-OK refresh response. A 4xx means the provider looked at the
 * request and said no, except 408 and 429, which say nothing about the token.
 * Within the 4xx range the RFC 6749 `error` field separates a revoked grant
 * (invalid_grant: refused) from a bad client id or secret (invalid_client:
 * config), because both can arrive as 400 or 401. A body without that field
 * falls back to the status alone. Square's documented OAuth errors do not use
 * the RFC field, so for Square this split only applies if it starts to.
 */
export const classifyRefreshFailure = async (res: {
  status: number;
  json?: () => Promise<unknown>;
}): Promise<RefreshResult> => {
  const { status } = res;
  if (status < 400 || status >= 500 || status === 408 || status === 429) {
    return { outcome: 'unavailable', cause: 'provider' };
  }

  let code: unknown;
  try {
    code = ((await res.json?.()) as { error?: unknown } | undefined)?.error;
  } catch {
    code = undefined;
  }
  if (typeof code === 'string' && CLIENT_ERRORS.has(code)) {
    return { outcome: 'unavailable', cause: 'config' };
  }
  return { outcome: 'refused' };
};

