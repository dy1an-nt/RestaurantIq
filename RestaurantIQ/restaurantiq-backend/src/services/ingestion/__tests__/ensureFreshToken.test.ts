/**
 * The shared token freshness check, run once per provider so Square and
 * DoorDash are held to the same behaviour: refresh inside the expiry window,
 * disconnect and throw when a refresh fails, migrate legacy ciphertext forward.
 */
import { randomBytes, createCipheriv } from 'crypto';

// Capture every restaurants update so tests can assert what gets persisted.
const mockUpdateCalls: Array<{ payload: any; id: string; col: string }> = [];
const mockState = { error: null as any };

jest.mock('../../../db', () => ({
  supabase: {
    from: (_table: string) => ({
      update: (payload: any) => ({
        eq: (col: string, id: string) => {
          mockUpdateCalls.push({ payload, id, col });
          return Promise.resolve({ error: mockState.error });
        },
      }),
    }),
  },
}));

import { ensureFreshToken, TokenProvider } from '../ensureFreshToken';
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
  const provider: TokenProvider = { ...base, refresh: refreshMock };
  const col = base.columns;
  const original = { ...process.env };

  const creds = (overrides: Record<string, unknown> = {}) => ({
    id: 'rest-1',
    [col.accessToken]: encryptToken('stored-access'),
    [col.refreshToken]: encryptToken('stored-refresh'),
    [col.expiresAt]: inMs(HOUR),
    ...overrides,
  });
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
    refreshMock.mockResolvedValue({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: newExpiry,
    });

    await expect(ensureFreshToken(expired(), provider)).resolves.toBe('new-access');
    expect(refreshMock).toHaveBeenCalledWith('stored-refresh');

    expect(mockUpdateCalls).toHaveLength(1);
    const { payload, id, col: filter } = mockUpdateCalls[0];
    expect(filter).toBe('id');
    expect(id).toBe('rest-1');
    expect(payload[col.connected]).toBe(true);
    expect(payload[col.expiresAt]).toBe(newExpiry);
    expect(decryptToken(payload[col.accessToken])).toBe('new-access');
    expect(decryptToken(payload[col.refreshToken])).toBe('new-refresh');
  });

  it('refreshes inside the 5 minute expiry window', async () => {
    refreshMock.mockResolvedValue({ accessToken: 'windowed-access', expiresAt: inMs(HOUR) });
    await expect(
      ensureFreshToken(creds({ [col.expiresAt]: inMs(2 * 60 * 1000) }), provider),
    ).resolves.toBe('windowed-access');
  });

  it('keeps the existing refresh token when the provider does not rotate it', async () => {
    refreshMock.mockResolvedValue({ accessToken: 'new-access', expiresAt: inMs(HOUR) });
    await ensureFreshToken(expired(), provider);
    expect(decryptToken(mockUpdateCalls[0].payload[col.refreshToken])).toBe('stored-refresh');
  });

  it('marks the integration disconnected and throws when refresh fails', async () => {
    refreshMock.mockResolvedValue(null);
    await expect(ensureFreshToken(expired(), provider)).rejects.toThrow(
      `${label} integration disconnected. Reconnect required.`,
    );
    expect(mockUpdateCalls).toEqual([
      { id: 'rest-1', col: 'id', payload: { [col.connected]: false } },
    ]);
  });

  it('disconnects when expired and no refresh token is stored', async () => {
    refreshMock.mockResolvedValue(null);
    await expect(
      ensureFreshToken(expired({ [col.refreshToken]: null }), provider),
    ).rejects.toThrow(/disconnected/);
    expect(refreshMock).toHaveBeenCalledWith(null);
    expect(mockUpdateCalls[0].payload).toEqual({ [col.connected]: false });
  });

  it('still returns the refreshed token when persisting it fails', async () => {
    mockState.error = { message: 'db write failed' };
    refreshMock.mockResolvedValue({ accessToken: 'new-access', expiresAt: inMs(HOUR) });
    await expect(ensureFreshToken(expired(), provider)).resolves.toBe('new-access');
    expect(mockUpdateCalls).toHaveLength(1);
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
    expect(decryptToken(mockUpdateCalls[0].payload[col.accessToken])).toBe('legacy-access');
  });

  it('encrypts a plaintext access token left over from before encryption', async () => {
    await expect(
      ensureFreshToken(creds({ [col.accessToken]: 'plain-access' }), provider),
    ).resolves.toBe('plain-access');
    expect(decryptToken(mockUpdateCalls[0].payload[col.accessToken])).toBe('plain-access');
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
