/**
 * The shared token freshness check, run once per provider so Square and
 * DoorDash are held to the same behaviour: refresh inside the expiry window,
 * disconnect and throw when a refresh fails, migrate legacy ciphertext forward.
 */
import { randomBytes, createCipheriv } from 'crypto';

// One stored restaurants row, so an update only lands when its filters still
// match, as in Postgres. mockUpdateCalls records the updates that landed.
type MockRow = Record<string, unknown>;
const mockUpdateCalls: MockRow[] = [];
const mockState = { error: null as any, row: {} as MockRow };

jest.mock('../../../db', () => ({
  supabase: {
    from: (_table: string) => ({
      update: (payload: MockRow) => {
        const filters: Array<(row: MockRow) => boolean> = [];
        // NULL is neither like nor not like a pattern, as in SQL.
        const like = (value: unknown, pattern: string) =>
          new RegExp(`^${pattern.replace(/%/g, '.*')}$`).test(String(value));
        const query: any = {
          eq: (col: string, value: unknown) => {
            // SQL equality never matches NULL.
            filters.push((row) => value !== null && row[col] === value);
            return query;
          },
          is: (col: string, value: null) => {
            filters.push((row) => row[col] === value);
            return query;
          },
          like: (col: string, pattern: string) => {
            filters.push((row) => row[col] !== null && like(row[col], pattern));
            return query;
          },
          not: (col: string, _op: 'like', pattern: string) => {
            filters.push((row) => row[col] !== null && !like(row[col], pattern));
            return query;
          },
          select: () => query,
          then: (resolve: (r: unknown) => unknown) => {
            if (mockState.error) return resolve({ data: null, error: mockState.error });
            if (!filters.every((matches) => matches(mockState.row))) {
              return resolve({ data: [], error: null });
            }
            mockUpdateCalls.push(payload);
            Object.assign(mockState.row, payload);
            return resolve({ data: [{ id: mockState.row.id }], error: null });
          },
        };
        return query;
      },
    }),
  },
}));

import {
  ensureFreshToken,
  connectionChangedMessage,
  refreshRefusedMessage,
  refreshUnavailableMessage,
  TokenProvider,
} from '../ensureFreshToken';
import { RefreshedToken } from '../tokenRefresh';
import { isAuthError } from '../../syncScheduler';
import { SQUARE_TOKENS } from '../../square/ingestSquare';
import { DOORDASH_TOKENS } from '../../doordash/ingestDoorDash';
import { refreshAccessToken as squareRefresh } from '../../square/squareClient';
import { refreshAccessToken as doordashRefresh } from '../../doordash/doordashClient';
import {
  encryptToken,
  decryptToken,
  EncryptionKeyMismatchError,
} from '../../../lib/tokenCrypto';

const KEY = randomBytes(32).toString('hex');
const HOUR = 60 * 60 * 1000;
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
const refreshed = (token: RefreshedToken) => ({ outcome: 'refreshed' as const, token });

describe('provider wiring', () => {
  it('Square uses its own client refresh and the pos_connected flag', () => {
    expect(SQUARE_TOKENS.refresh).toBe(squareRefresh);
    expect(SQUARE_TOKENS.columns.connected).toBe('pos_connected');
  });

  it('DoorDash uses its own client refresh and the delivery_connected flag', () => {
    expect(DOORDASH_TOKENS.refresh).toBe(doordashRefresh);
    expect(DOORDASH_TOKENS.columns.connected).toBe('delivery_connected');
  });
});

describe.each([
  ['Square', SQUARE_TOKENS],
  ['DoorDash', DOORDASH_TOKENS],
])('ensureFreshToken (%s)', (label, base) => {
  const refreshMock = jest.fn();
  const revokeMock = jest.fn();
  const provider: TokenProvider = { ...base, refresh: refreshMock, revoke: revokeMock };
  const col = base.columns;
  const original = { ...process.env };

  /** Store a connected row and return the copy a sync would have read. */
  const creds = (overrides: Record<string, unknown> = {}) => {
    const read = {
      id: 'rest-1',
      [col.accessToken]: encryptToken('stored-access'),
      [col.refreshToken]: encryptToken('stored-refresh'),
      [col.expiresAt]: inMs(HOUR),
      ...overrides,
    };
    mockState.row = { ...read, [col.connected]: true };
    return read;
  };
  const expired = (overrides: Record<string, unknown> = {}) =>
    creds({ [col.expiresAt]: inMs(-1000), ...overrides });

  beforeEach(() => {
    process.env = { ...original };
    process.env.ACTIVE_TOKEN_ENCRYPTION_KEY = KEY;
    delete process.env.LEGACY_TOKEN_ENCRYPTION_KEYS;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    mockUpdateCalls.length = 0;
    mockState.error = null;
    refreshMock.mockReset();
    revokeMock.mockReset().mockResolvedValue(true);
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it('returns the stored token without refreshing when not near expiry', async () => {
    await expect(ensureFreshToken(creds(), provider)).resolves.toBe('stored-access');
    expect(refreshMock).not.toHaveBeenCalled();
    expect(mockUpdateCalls).toHaveLength(0);
  });

  it('returns the stored token when no expiry is recorded', async () => {
    await expect(ensureFreshToken(creds({ [col.expiresAt]: null }), provider)).resolves.toBe(
      'stored-access',
    );
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('refreshes an expired token and persists the new credentials', async () => {
    const newExpiry = inMs(HOUR);
    refreshMock.mockResolvedValue(
      refreshed({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresAt: newExpiry }),
    );

    await expect(ensureFreshToken(expired(), provider)).resolves.toBe('new-access');
    expect(refreshMock).toHaveBeenCalledWith('stored-refresh');

    expect(mockUpdateCalls).toHaveLength(1);
    expect(mockState.row[col.connected]).toBe(true);
    expect(mockState.row[col.expiresAt]).toBe(newExpiry);
    expect(decryptToken(mockState.row[col.accessToken] as string)).toBe('new-access');
    expect(decryptToken(mockState.row[col.refreshToken] as string)).toBe('new-refresh');
    expect(revokeMock).not.toHaveBeenCalled();
  });

  it('refreshes inside the 5 minute expiry window', async () => {
    refreshMock.mockResolvedValue(
      refreshed({ accessToken: 'windowed-access', expiresAt: inMs(HOUR) }),
    );
    await expect(
      ensureFreshToken(creds({ [col.expiresAt]: inMs(2 * 60 * 1000) }), provider),
    ).resolves.toBe('windowed-access');
  });

  it('keeps the existing refresh token when the provider does not rotate it', async () => {
    refreshMock.mockResolvedValue(refreshed({ accessToken: 'new-access', expiresAt: inMs(HOUR) }));
    await ensureFreshToken(expired(), provider);
    expect(decryptToken(mockState.row[col.refreshToken] as string)).toBe('stored-refresh');
  });

  it('refreshes when the stored expiry is not a valid date', async () => {
    refreshMock.mockResolvedValue(refreshed({ accessToken: 'new-access', expiresAt: inMs(HOUR) }));
    await expect(
      ensureFreshToken(creds({ [col.expiresAt]: 'not-a-date' }), provider),
    ).resolves.toBe('new-access');
    expect(refreshMock).toHaveBeenCalledWith('stored-refresh');
  });

  it.each(['provider', 'config'] as const)(
    'throws without disconnecting when refresh is unavailable (%s)',
    async (cause) => {
      refreshMock.mockResolvedValue({ outcome: 'unavailable', cause });
      await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
        refreshUnavailableMessage(label, cause),
      );
      expect(mockUpdateCalls).toHaveLength(0);
    },
  );

  it('marks the integration disconnected and throws when refresh is refused', async () => {
    refreshMock.mockResolvedValue({ outcome: 'refused' });
    await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
      `${label} integration disconnected. Reconnect required.`,
    );
    expect(mockUpdateCalls).toEqual([{ [col.connected]: false }]);
  });

  it('disconnects when expired and no refresh token is stored', async () => {
    refreshMock.mockResolvedValue({ outcome: 'refused' });
    await expect(
      ensureFreshToken(expired({ [col.refreshToken]: null }), provider),
    ).rejects.toThrow(/disconnected/);
    expect(refreshMock).toHaveBeenCalledWith(null);
    expect(mockUpdateCalls[0]).toEqual({ [col.connected]: false });
  });

  it('still returns the refreshed token when persisting it fails', async () => {
    mockState.error = { message: 'db write failed' };
    refreshMock.mockResolvedValue(refreshed({ accessToken: 'new-access', expiresAt: inMs(HOUR) }));
    await expect(ensureFreshToken(expired(), provider)).resolves.toBe('new-access');
    expect(revokeMock).not.toHaveBeenCalled();
  });

  describe('when the owner changes the connection during the refresh', () => {
    const disconnected = {
      [col.accessToken]: null,
      [col.refreshToken]: null,
      [col.expiresAt]: null,
      [col.connected]: false,
    };
    const reconnected = {
      [col.accessToken]: 'aa11:bb22:cc33', // /connect always stores ciphertext
      [col.refreshToken]: null,
      [col.expiresAt]: null,
      [col.connected]: true,
    };
    /** Answer the refresh only after the owner's change has been stored. */
    const refreshDuring = (change: MockRow, result: unknown) =>
      refreshMock.mockImplementation(async () => {
        Object.assign(mockState.row, change);
        return result;
      });
    const newToken = () => refreshed({ accessToken: 'new-access', expiresAt: inMs(HOUR) });

    it.each([
      ['disconnect', disconnected],
      ['reconnect', reconnected],
    ])('a %s is kept, and the unused new token is revoked', async (_name, change) => {
      refreshDuring(change, newToken());
      await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
        connectionChangedMessage(label),
      );
      expect(mockState.row).toMatchObject(change);
      expect(revokeMock).toHaveBeenCalledWith('new-access');
    });

    it('a refused refresh does not disconnect the new connection', async () => {
      refreshDuring(reconnected, { outcome: 'refused' });
      await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
        connectionChangedMessage(label),
      );
      expect(mockState.row).toMatchObject(reconnected);
    });

    it('still reports the change when the revoke throws', async () => {
      revokeMock.mockRejectedValue(new Error('ECONNRESET'));
      refreshDuring(disconnected, newToken());
      await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
        connectionChangedMessage(label),
      );
    });

    it('re-encrypting a valid token does not restore it after a disconnect', async () => {
      const read = creds({ [col.accessToken]: 'plain-access' });
      Object.assign(mockState.row, disconnected);
      await ensureFreshToken(read, provider);
      expect(mockState.row).toMatchObject(disconnected);
    });

    it.each(['plaintext', 'legacy key'])(
      're-encrypting a %s token with no expiry does not replace a reconnect with no expiry',
      async (kind) => {
        const oldKey = randomBytes(32).toString('hex');
        process.env.ACTIVE_TOKEN_ENCRYPTION_KEY = oldKey;
        const stored = kind === 'plaintext' ? 'plain-access' : encryptToken('old-access');
        process.env.ACTIVE_TOKEN_ENCRYPTION_KEY = KEY;
        process.env.LEGACY_TOKEN_ENCRYPTION_KEYS = oldKey;

        const read = creds({ [col.accessToken]: stored, [col.expiresAt]: null });
        Object.assign(mockState.row, reconnected);
        await ensureFreshToken(read, provider);
        expect(mockState.row).toMatchObject(reconnected);
      },
    );
  });

  it('re-encrypts a token that has no recorded expiry', async () => {
    await ensureFreshToken(
      creds({ [col.accessToken]: 'plain-access', [col.expiresAt]: null }),
      provider,
    );
    expect(decryptToken(mockState.row[col.accessToken] as string)).toBe('plain-access');
  });

  it('migrates legacy-key ciphertext forward on a valid-token read', async () => {
    const oldKey = randomBytes(32).toString('hex');
    process.env.ACTIVE_TOKEN_ENCRYPTION_KEY = oldKey;
    const legacy = encryptToken('legacy-access');
    process.env.ACTIVE_TOKEN_ENCRYPTION_KEY = KEY;
    process.env.LEGACY_TOKEN_ENCRYPTION_KEYS = oldKey;

    await expect(
      ensureFreshToken(creds({ [col.accessToken]: legacy }), provider),
    ).resolves.toBe('legacy-access');
    expect(refreshMock).not.toHaveBeenCalled();
    expect(mockUpdateCalls).toHaveLength(1);
    expect(decryptToken(mockState.row[col.accessToken] as string)).toBe('legacy-access');
  });

  it('encrypts a plaintext access token left over from before encryption', async () => {
    await expect(
      ensureFreshToken(creds({ [col.accessToken]: 'plain-access' }), provider),
    ).resolves.toBe('plain-access');
    expect(decryptToken(mockState.row[col.accessToken] as string)).toBe('plain-access');
  });

  it('throws EncryptionKeyMismatchError when no configured key decrypts the token', async () => {
    const otherKey = Buffer.from(randomBytes(32));
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', otherKey, iv);
    const ct = Buffer.concat([cipher.update('x', 'utf8'), cipher.final()]);
    const foreign = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ct.toString('hex')}`;

    await expect(
      ensureFreshToken(creds({ [col.accessToken]: foreign }), provider),
    ).rejects.toBeInstanceOf(EncryptionKeyMismatchError);
    expect(mockUpdateCalls).toHaveLength(0);
  });
});

describe.each(['Square', 'DoorDash'])('refresh errors vs the scheduler (%s)', (label) => {
  it('a connection changed mid-refresh is recorded as failed and retried', () => {
    expect(isAuthError(connectionChangedMessage(label))).toBe(false);
  });

  it('a refused refresh is recorded as token_expired', () => {
    expect(isAuthError(refreshRefusedMessage(label))).toBe(true);
  });

  it.each(['provider', 'config'] as const)(
    'an unavailable refresh (%s) is recorded as failed and retried',
    (cause) => {
      expect(isAuthError(refreshUnavailableMessage(label, cause))).toBe(false);
    },
  );
});
