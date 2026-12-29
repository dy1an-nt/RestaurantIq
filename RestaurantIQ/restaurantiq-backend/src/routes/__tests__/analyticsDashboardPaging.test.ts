/**
 * GET /api/analytics/dashboard pages through daily_summaries. Rows that tie on
 * the sort column have no fixed order between requests, so paging needs a unique
 * tiebreaker or a row can be skipped or counted twice.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('../../services/__tests__/fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

delete process.env.SUPABASE_URL;
process.env.SUPABASE_JWT_SECRET = 'test-secret';

import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import analyticsRouter from '../analytics';
import { utcDateDaysAgo } from '../../lib/dates';
import type { FakePostgrest } from '../../services/__tests__/fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const app = express();
app.use('/api/analytics', analyticsRouter);

const REST = 'rest-1';
const token = jwt.sign({ sub: 'user-1' }, 'test-secret', { audience: 'authenticated', expiresIn: '1h' });

const getDashboard = async () => {
  const res = await request(app)
    .get('/api/analytics/dashboard?days=30')
    .set({ Authorization: `Bearer ${token}` });
  expect(res.status).toBe(200);
  return res.body.data;
};

beforeEach(() => {
  server.reset();
  server.seed('restaurants', [{ id: REST, user_id: 'user-1' }]);
});

it('counts each daily summary exactly once in revenueTrend', async () => {
  const date = utcDateDaysAgo(1);
  const summaries = Array.from({ length: 1500 }, (_, i) => ({
    id: randomUUID(),
    restaurant_id: REST,
    menu_item_id: `item-${i}`,
    date,
    total_quantity: 1,
    total_revenue_cents: 1000 + i,
    total_orders: 1,
    menu_items: { name: `Item ${i}`, category: 'Mains' },
  }));
  server.seed('daily_summaries', summaries);

  const { revenueTrend } = await getDashboard();
  expect(revenueTrend).toEqual([
    { date, revenue_cents: summaries.reduce((sum, s) => sum + s.total_revenue_cents, 0) },
  ]);
});
