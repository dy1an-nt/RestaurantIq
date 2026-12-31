/**
 * GET /api/menu-items lists the whole menu with 30-day totals. Both reads can
 * pass the API's 1,000-row cap, which cuts a response short without an error.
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

it('lists every item with its full 30-day sales', async () => {
  const items = Array.from({ length: 1200 }, (_, i) => ({
    id: `item-${String(i).padStart(5, '0')}`,
    restaurant_id: REST,
    name: `Item ${i}`,
    created_at: '2026-01-01T00:00:00.000Z',
  }));
  server.seed('restaurants', [{ id: REST, user_id: 'user-1' }]);
  server.seed('menu_items', items);
  server.seed(
    'daily_summaries',
    [1, 20].flatMap((ago) =>
      items.map((item) => ({
        id: `${item.id}-${ago}`,
        restaurant_id: REST,
        menu_item_id: item.id,
        date: utcDateDaysAgo(ago),
        total_revenue_cents: 100,
        total_orders: 1,
      })),
    ),
  );

  const res = await request(app).get('/api/menu-items').set({ Authorization: `Bearer ${token}` });
  expect(res.status).toBe(200);
  const listed = res.body.data as Array<{ id: string; revenue_30d_cents: number; orders_30d: number }>;
  expect(new Set(listed.map((i) => i.id)).size).toBe(1200);
  expect(listed.every((i) => i.revenue_30d_cents === 200 && i.orders_30d === 2)).toBe(true);
});
