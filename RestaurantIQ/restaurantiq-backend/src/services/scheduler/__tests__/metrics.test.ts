/**
 * getRestaurantSyncMetrics() must cover a restaurant's whole job history, which
 * grows past the server's row cap within weeks. The sums are done in SQL, so
 * metrics.dbtest.ts covers the arithmetic against a real database. These tests
 * cover the call and what is done with its answer.
 */
jest.mock('../../../db', () => {
  const { createFakePostgrest } = require('../../__tests__/fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

import { randomUUID } from 'crypto';
import { supabase } from '../../../db';
import { getRestaurantSyncMetrics } from '../metrics';
import type { FakePostgrest } from '../../__tests__/fakePostgrest';

const server = (jest.requireMock('../../../db') as { __server: FakePostgrest }).__server;

const RESTAURANT = randomUUID();

const TOTALS = {
  total_syncs: 1500,
  successful_syncs: 1000,
  failed_syncs: 500,
  average_duration_ms: 1234,
  retry_count: 500,
  active_sync_count: 0,
  last_successful_sync_at: '2026-03-02T00:00:00+00:00',
  last_failed_sync_at: '2026-03-01T00:00:00+00:00',
};

const ZEROS = {
  total_syncs: 0,
  successful_syncs: 0,
  failed_syncs: 0,
  success_rate: 0,
  average_duration_ms: 0,
  retry_count: 0,
  active_sync_count: 0,
  last_successful_sync_at: null,
  last_failed_sync_at: null,
};

const answerRpc = (data: unknown, error: { message: string } | null = null) =>
  jest.spyOn(supabase, 'rpc').mockReturnValue(Promise.resolve({ data, error }) as any);

beforeEach(() => server.reset());
afterEach(() => jest.restoreAllMocks());

it('counts a history longer than 1,000 jobs', async () => {
  server.seed(
    'sync_jobs',
    Array.from({ length: 1500 }, (_, i) => ({
      restaurant_id: RESTAURANT,
      status: i < 1000 ? 'success' : 'failed',
      duration_ms: 1234,
      retry_count: i < 1000 ? 0 : 1,
      completed_at: null,
    })),
  );
  const rpc = answerRpc(TOTALS);

  const metrics = await getRestaurantSyncMetrics(RESTAURANT);

  expect(metrics).toEqual({ ...TOTALS, success_rate: 1000 / 1500 });
  expect(rpc).toHaveBeenCalledWith('sync_metrics', { p_restaurant_id: RESTAURANT });
});

it('reports a success rate of 0 when nothing has finished', async () => {
  answerRpc({ ...ZEROS, success_rate: undefined, active_sync_count: 1 });

  await expect(getRestaurantSyncMetrics(RESTAURANT)).resolves.toEqual({
    ...ZEROS,
    active_sync_count: 1,
  });
});

it('returns zeros and logs when the function call fails', async () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  answerRpc(null, { message: 'function not found' });

  await expect(getRestaurantSyncMetrics(RESTAURANT)).resolves.toEqual(ZEROS);
  expect(logged).toHaveBeenCalledWith(
    '[metrics] getRestaurantSyncMetrics failed:',
    'function not found',
  );
});
