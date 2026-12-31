type Row = Record<string, unknown>;

const mockRows: Row[] = [];
let mockError: { message: string } | null = null;

// An insert appends and an upsert replaces the row that matches on onConflict.
// Columns left out of an upsert keep their stored value, as in Postgres.
jest.mock('../../db', () => ({
  supabase: {
    from: () => ({
      insert: async (row: Row) => {
        if (!mockError) mockRows.push({ ...row });
        return { error: mockError };
      },
      upsert: async (row: Row, opts: { onConflict: string }) => {
        if (mockError) return { error: mockError };
        const existing = mockRows.find((r) => r[opts.onConflict] === row[opts.onConflict]);
        if (existing) Object.assign(existing, row);
        else mockRows.push({ ...row });
        return { error: null };
      },
    }),
  },
}));

import { saveForecast } from '../forecastCacheRepo';

const save = (restaurantId: string, version: number) =>
  saveForecast(restaurantId, { version }, { input: version * 10, output: version }, 14 + version, version);

describe('saveForecast', () => {
  beforeEach(() => {
    mockRows.length = 0;
    mockError = null;
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it('keeps one row per restaurant and refreshes every column', async () => {
    jest.setSystemTime(new Date('2026-03-01T10:00:00.000Z'));
    await save('rest-a', 1);
    await save('rest-b', 1);
    jest.setSystemTime(new Date('2026-03-02T10:00:00.000Z'));
    await save('rest-a', 2);

    expect(mockRows.filter((r) => r.restaurant_id === 'rest-a')).toEqual([
      {
        restaurant_id: 'rest-a',
        payload: { version: 2 },
        input_tokens: 20,
        output_tokens: 2,
        trailing_days: 16,
        projection_days: 2,
        // The cache TTL is measured from this, so a replaced row must move it.
        generated_at: '2026-03-02T10:00:00.000Z',
      },
    ]);
    expect(mockRows).toHaveLength(2);
  });

  it('throws when the write fails', async () => {
    mockError = { message: 'boom' };
    await expect(save('rest-a', 1)).rejects.toThrow('Failed to save forecast cache');
  });
});
