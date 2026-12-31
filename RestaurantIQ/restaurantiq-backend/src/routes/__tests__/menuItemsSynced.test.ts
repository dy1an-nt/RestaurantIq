/**
 * PATCH /api/menu-items/:id. Each sync overwrites the name and category of a
 * synced item, so an edit to them would silently disappear. It is refused.
 */
jest.mock('../../db', () => {
  const { createFakeSupabase: make } = require('../../services/ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});

delete process.env.SUPABASE_URL;
process.env.SUPABASE_JWT_SECRET = 'test-secret';

import express from 'express';
import 'express-async-errors';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { supabase } from '../../db';
import { errorHandler } from '../../middleware/errorHandler';
import menuItemsRouter from '../menuItems';

const db = supabase as any;
const app = express();
app.use(express.json());
app.use('/api/menu-items', menuItemsRouter);
app.use(errorHandler);

const token = jwt.sign({ sub: 'user-1' }, 'test-secret', { audience: 'authenticated', expiresIn: '1h' });
const patch = (id: string, body: object) =>
  request(app).patch(`/api/menu-items/${id}`).set({ Authorization: `Bearer ${token}` }).send(body);
const stored = (id: string) => db.__rows('menu_items').find((m: any) => m.id === id);

beforeEach(() => {
  db.__reset();
  db.__seed('restaurants', [{ id: 'rest-1', user_id: 'user-1' }]);
  db.__seed(
    'menu_items',
    ['square', 'doordash', 'manual', null].map((source) => ({
      id: `item-${source}`,
      restaurant_id: 'rest-1',
      name: 'Burger',
      category: 'Mains',
      price_cents: 1000,
      cost_cents: null,
      source,
    })),
  );
});

it.each([
  ['square', 'Square', { name: 'New' }],
  ['doordash', 'DoorDash', { category: 'New' }],
  ['square', 'Square', { category: null, cost_cents: 300 }],
])('refuses a name or category change on a %s item and saves nothing', async (source, label, body) => {
  const res = await patch(`item-${source}`, body);
  expect(res.status).toBe(409);
  expect(res.body.data).toBeNull();
  expect(res.body.error).toContain(label);
  expect(stored(`item-${source}`)).toMatchObject({ name: 'Burger', category: 'Mains', cost_cents: null });
});

it('still saves the cost of a synced item', async () => {
  const res = await patch('item-square', { cost_cents: 300 });
  expect(res.status).toBe(200);
  expect(stored('item-square').cost_cents).toBe(300);
});

it.each(['manual', 'null'])('still edits an item that no sync updates (%s)', async (source) => {
  const res = await patch(`item-${source}`, { name: 'New', category: 'Lunch' });
  expect(res.status).toBe(200);
  expect(stored(`item-${source}`)).toMatchObject({ name: 'New', category: 'Lunch' });
});
