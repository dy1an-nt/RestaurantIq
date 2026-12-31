/**
 * discoverActiveIntegrations() must see every restaurant. A read that stops at
 * the server's row cap leaves the restaurants past it unsynced, with no error.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('./fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

import { randomUUID } from 'crypto';
import { supabase } from '../../db';
import { discoverActiveIntegrations } from '../syncScheduler';
import type { FakePostgrest } from './fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const restaurant = () => ({ id: randomUUID(), pos_connected: true, square_location_id: 'loc' });

beforeEach(() => server.reset());

it('discovers every restaurant when there are more than 1,000', async () => {
  const rows = Array.from({ length: 2201 }, restaurant);
  server.seed('restaurants', rows);

  const found = await discoverActiveIntegrations();

  expect(found).toHaveLength(rows.length);
  expect(new Set(found.map((f) => f.row.id))).toEqual(new Set(rows.map((r) => r.id)));
});

it('logs and returns nothing when a page cannot be read', async () => {
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const failed = { data: null, error: { message: 'connection reset' } };
  const builder: any = {
    select: () => builder,
    order: () => builder,
    range: () => Promise.resolve(failed),
    then: (resolve: any, reject: any) => Promise.resolve(failed).then(resolve, reject),
  };
  const from = jest.spyOn(supabase, 'from').mockReturnValue(builder);

  await expect(discoverActiveIntegrations()).resolves.toEqual([]);
  expect(logged).toHaveBeenCalledWith('[sync] failed to discover integrations:', 'connection reset');

  from.mockRestore();
  logged.mockRestore();
});
