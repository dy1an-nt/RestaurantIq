/**
 * analyzeChannelMargins() must see the whole menu, however long it is. A read
 * that stops at the server's row cap leaves out the sales of every missing item.
 * Orders are grouped in SQL, so analyticsFunctions.dbtest.ts covers those.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('./fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

import { randomUUID } from 'crypto';
import { analyzeChannelMargins } from '../channelMarginService';
import type { FakePostgrest } from './fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const RESTAURANT = randomUUID();

const menuItem = (id: string) => ({
  id,
  restaurant_id: RESTAURANT,
  name: 'Burger',
  price_cents: 1000,
  cost_cents: 300,
  created_at: '2026-01-01T00:00:00.000Z',
});

it('includes every item on a menu of more than 1,000', async () => {
  const soldItem = randomUUID();
  const orderId = randomUUID();
  server.seed('menu_items', [
    ...Array.from({ length: 1200 }, () => menuItem(randomUUID())),
    menuItem(soldItem),
  ]);
  server.seed('orders', [
    { id: orderId, restaurant_id: RESTAURANT, source: 'square', ordered_at: new Date(Date.now() - 1000).toISOString() },
  ]);
  server.seed('order_items', [
    { id: randomUUID(), order_id: orderId, menu_item_id: soldItem, quantity: 1, unit_price_cents: 1000 },
  ]);

  const { summary } = await analyzeChannelMargins(RESTAURANT, 2000, 0);
  expect(summary.in_house).toMatchObject({ order_count: 1, gross_cents: 1000 });
});
