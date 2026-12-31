/**
 * The one access-token freshness check for every provider integration.
 *
 * Each provider supplies its column names and its network refresh call
 * (TokenProvider); everything else is shared, so Square and DoorDash handle an
 * expired, missing or legacy-encrypted token the same way.
 */
import { supabase } from '../../db';
import {
  decryptTokenSafe,
  decryptTokenWithMeta,
  encryptToken,
  EncryptionKeyMismatchError,
} from '../../lib/tokenCrypto';
import { RefreshResult, UnavailableCause } from './tokenRefresh';

/** Refresh the access token when it expires within this window. */
export const TOKEN_EXPIRY_WINDOW_MS = 5 * 60 * 1000;

export interface TokenProvider {
  /** Log prefix, e.g. 'square'. */
  name: string;
  /** Product name in user-facing errors, e.g. 'Square'. */
  label: string;
  columns: {
    accessToken: string;
    refreshToken: string;
    expiresAt: string;
    /** Boolean "integration connected" flag on the restaurants row. */
    connected: string;
  };
  refresh: (refreshToken: string | null) => Promise<RefreshResult>;
  /**
   * Revoke an access token at the provider. Resolves true only when the
   * provider confirms it. Omit for a provider with no revoke call.
   */
  revoke?: (accessToken: string) => Promise<boolean>;
}

/**
 * The errors a failed refresh throws. They are the contract with the
 * scheduler's isAuthError: refused must match it (token_expired, no retry),
 * unavailable and changed must not (failed, retried). Tests pin all three.
 */
export const refreshRefusedMessage = (label: string): string =>
  `${label} integration disconnected. Reconnect required.`;
export const refreshUnavailableMessage = (label: string, cause: UnavailableCause): string =>
  cause === 'config'
    ? `${label} sync is not configured on the server. The sync will retry.`
    : `${label} sign-in service is unavailable right now. The sync will retry.`;

export const connectionChangedMessage = (label: string): string =>
  `${label} connection changed during the sync. The sync will retry.`;

export type TokenCreds = { id: string } & Record<string, unknown>;

const column = (row: TokenCreds, name: string): string | null => {
  const value = row[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

/**
 * Decrypt the stored access token. A plaintext value (legacy row) is accepted
 * and flagged for re-encryption. A value that looks encrypted but matches no
 * configured key throws EncryptionKeyMismatchError, an operator error that the
 * scheduler records as `failed` rather than "customer must reconnect".
 */
const readAccessToken = (
  stored: string | null,
): { plaintext: string; needsReEncrypt: boolean } => {
  if (!stored) return { plaintext: '', needsReEncrypt: false };
  if (!stored.includes(':')) return { plaintext: decryptTokenSafe(stored), needsReEncrypt: true };
  try {
    const meta = decryptTokenWithMeta(stored);
    return { plaintext: meta.plaintext, needsReEncrypt: !meta.usedActiveKey };
  } catch {
    throw new EncryptionKeyMismatchError();
  }
};

/**
 * Update the restaurants row only if its connection is still the one we read:
 * connected, with the same stored access token. The owner can disconnect or
 * reconnect while a refresh is in flight, and that choice must win.
 *
 * Filters travel in the request URL, which gets logged, so the token itself is
 * never sent. encryptToken starts each value with a random IV that is not
 * secret and is new on every write, so the IV identifies the stored value. A
 * plaintext token has no IV, so the filter checks that it is still plaintext.
 *
 * `changed` is true when the write succeeded but matched no row.
 */
const updateIfUnchanged = async (
  restaurant: TokenCreds,
  columns: TokenProvider['columns'],
  updates: Record<string, unknown>,
): Promise<{ changed: boolean; error: { message: string } | null }> => {
  const stored = restaurant[columns.accessToken];
  const matching = supabase
    .from('restaurants')
    .update(updates)
    .eq('id', restaurant.id)
    .eq(columns.connected, true);
  let sameToken;
  if (typeof stored !== 'string') sameToken = matching.is(columns.accessToken, null);
  else if (stored.includes(':')) sameToken = matching.like(columns.accessToken, `${stored.split(':')[0]}:%`);
  else sameToken = matching.not(columns.accessToken, 'like', '%:%');
  const { data, error } = await sameToken.select('id');
  return { changed: !error && (data ?? []).length === 0, error };
};

/**
 * Return a usable access token, refreshing it first when it has expired or
 * expires within TOKEN_EXPIRY_WINDOW_MS. A row with no recorded expiry is
 * treated as fresh, since nothing proves it stale. An expiry that does not
 * parse as a date is treated as expired, so a corrupt value costs one refresh
 * instead of silently skipping every future one.
 *
 * Side effects on the restaurants row:
 *  - Valid token stored under a legacy key or in plaintext: re-encrypted under
 *    the active key.
 *  - Successful refresh: new access token, expiry and refresh token persisted
 *    (encrypted). A failed write is logged and the fresh token is still
 *    returned, so the sync can proceed.
 *  - Refused refresh (none stored, or the provider rejected it): the
 *    integration is marked disconnected and this throws. The message matches
 *    the scheduler's isAuthError, so the job is recorded as token_expired and
 *    not retried.
 *  - Unavailable refresh: the row is left alone and this throws a message that
 *    does not match isAuthError, so the job is recorded as failed and retried.
 *    A provider outage must not disconnect every tenant it touches.
 *  - Connection changed by the owner during the refresh: the row is left as the
 *    owner set it, the new token is revoked where the provider supports it, and
 *    this throws. The job is retried and sees the owner's choice.
 */
export const ensureFreshToken = async (
  restaurant: TokenCreds,
  provider: TokenProvider,
): Promise<string> => {
  const { name, label, columns } = provider;
  const current = readAccessToken(column(restaurant, columns.accessToken));

  const expiresAtIso = column(restaurant, columns.expiresAt);
  const expiresAt = expiresAtIso ? new Date(expiresAtIso).getTime() : null;
  const expired =
    expiresAt !== null &&
    (Number.isNaN(expiresAt) || expiresAt - TOKEN_EXPIRY_WINDOW_MS <= Date.now());

  if (!expired) {
    if (current.needsReEncrypt && current.plaintext) {
      const { error } = await updateIfUnchanged(restaurant, columns, {
        [columns.accessToken]: encryptToken(current.plaintext),
      });
      if (error) {
        console.error(`[${name}] failed to migrate access token ciphertext:`, error.message);
      }
    }
    return current.plaintext;
  }

  const storedRefresh = column(restaurant, columns.refreshToken);
  const refreshToken = storedRefresh ? decryptTokenSafe(storedRefresh) : null;

  const result = await provider.refresh(refreshToken);

  if (result.outcome === 'unavailable') {
    console.error(
      `[${name}] token refresh unavailable`,
      JSON.stringify({ restaurantId: restaurant.id, cause: result.cause }),
    );
    throw new Error(refreshUnavailableMessage(label, result.cause));
  }

  if (result.outcome === 'refused') {
    const { changed, error } = await updateIfUnchanged(restaurant, columns, {
      [columns.connected]: false,
    });
    if (changed) throw new Error(connectionChangedMessage(label));
    if (error) {
      console.error(`[${name}] failed to mark integration disconnected:`, error.message);
    }
    console.error(
      `[${name}] token refresh failed`,
      JSON.stringify({
        restaurantId: restaurant.id,
        reason: refreshToken ? 'refresh_refused' : 'missing_refresh_token',
      }),
    );
    throw new Error(refreshRefusedMessage(label));
  }

  const refreshed = result.token;
  const updates: Record<string, unknown> = {
    [columns.accessToken]: encryptToken(refreshed.accessToken),
  };
  if (refreshed.expiresAt) updates[columns.expiresAt] = refreshed.expiresAt;
  // Keep the existing refresh token when the provider does not rotate it.
  const nextRefresh = refreshed.refreshToken ?? refreshToken;
  if (nextRefresh) updates[columns.refreshToken] = encryptToken(nextRefresh);

  const { changed, error } = await updateIfUnchanged(restaurant, columns, updates);
  if (changed) {
    // Nothing stores this token now, so it would stay valid with no way to
    // revoke it later. The owner's change stands even if the revoke fails.
    const revoked = await provider.revoke?.(refreshed.accessToken).catch(() => false);
    console.error(
      `[${name}] connection changed during token refresh`,
      JSON.stringify({ restaurantId: restaurant.id, revoked: revoked ?? null }),
    );
    throw new Error(connectionChangedMessage(label));
  }
  if (error) console.error(`[${name}] failed to persist refreshed token:`, error.message);

  return refreshed.accessToken;
};
