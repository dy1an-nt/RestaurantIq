/**
 * The trend on GET /api/menu-items compares two periods, so they have to be the
 * same length, or an item that sells the same every day looks like it is falling.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('../../services/__tests__/fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

delete process.env.SUPABASE_URL;
process.env.SUPABASE_JWT_SECRET = 'test-secret';

import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import menuItemsRouter from '../menuItems';
import { utcDateDaysAgo } from '../../lib/dates';
import type { FakePostgrest } from '../../services/__tests__/fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const app = express();
app.use('/api/menu-items', menuItemsRouter);

const REST = 'rest-1';
const token = jwt.sign({ sub: 'user-1' }, 'test-secret', { audience: 'authenticated', expiresIn: '1h' });

/** Seeds one item with `centsOn(daysAgo)` of sales a day for 30 days and returns its trend. */
const trendFor = async (centsOn: (daysAgo: number) => number): Promise<string> => {
  server.reset();
  server.seed('restaurants', [{ id: REST, user_id: 'user-1' }]);
  server.seed('menu_items', [
    { id: 'item-1', restaurant_id: REST, name: 'Soup', created_at: '2026-01-01T00:00:00.000Z' },
  ]);
  server.seed(
    'daily_summaries',
    Array.from({ length: 31 }, (_, ago) => ({
      id: `day-${String(ago).padStart(2, '0')}`,
      restaurant_id: REST,
      menu_item_id: 'item-1',
      date: utcDateDaysAgo(ago),
      total_revenue_cents: centsOn(ago),
      total_orders: 1,
    })),
  );
  const res = await request(app).get('/api/menu-items').set({ Authorization: `Bearer ${token}` });
  expect(res.status).toBe(200);
  return res.body.data[0].trend;
};

it('calls steady daily sales flat, even before today has any sales', async () => {
  expect(await trendFor((ago) => (ago === 0 ? 0 : 1000))).toBe('flat');
});

it('does not let the days before the two periods change the trend', async () => {
  expect(await trendFor((ago) => (ago > 28 ? 50_000 : 1000))).toBe('flat');
});

it('still reports a real fall and a real rise', async () => {
  expect(await trendFor((ago) => (ago <= 14 ? 750 : 1000))).toBe('down');
  expect(await trendFor((ago) => (ago <= 14 ? 1250 : 1000))).toBe('up');
});

it('splits the periods between 14 and 15 days ago, and starts at 28', async () => {
  const busyOn = (day: number) => trendFor((ago) => (ago === day ? 6000 : 1000));
  expect(await busyOn(14)).toBe('up');
  expect(await busyOn(15)).toBe('down');
  expect(await busyOn(28)).toBe('down');
});
