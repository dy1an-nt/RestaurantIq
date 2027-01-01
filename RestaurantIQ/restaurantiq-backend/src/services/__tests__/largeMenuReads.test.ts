/**
 * Analytics must see every row for a restaurant with a large menu. The API stops
 * at 1,000 rows without an error, so a read that does not page returns totals
 * that look right and are too low.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('./fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

import { generateAlerts } from '../alertsService';
import { buildChatContext } from '../chatDataContextBuilder';
import { fetchForecastInputs } from '../forecastService';
import { fetchInsightInputs } from '../insightsService';
import { analyzeMargins } from '../marginAnalysisService';
import { utcDateDaysAgo } from '../../lib/dates';
import type { FakePostgrest } from './fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const REST = 'rest-1';
const ITEMS = 1200;
/** Every item sells on each of these days, so each day alone passes the cap. */
const DAYS_AGO = [8, 1];
const REVENUE_CENTS = 600;
const pad = (n: number) => String(n).padStart(5, '0');

const everyDay = (revenueCents: number) => DAYS_AGO.map((ago) => ({ ago, revenueCents }));

/** `sales` lists what every item earns on each day, in the order the rows are stored. */
const seedRestaurant = (restaurantId: string, sales: Array<{ ago: number; revenueCents: number }>) => {
  const items = Array.from({ length: ITEMS }, (_, i) => ({
    id: `${restaurantId}-item-${pad(i)}`,
    restaurant_id: restaurantId,
    name: `Item ${i}`,
    category: 'Mains',
    price_cents: 1000,
    cost_cents: 400,
    created_at: '2026-01-01T00:00:00.000Z',
  }));
  server.seed('menu_items', items);
  server.seed(
    'daily_summaries',
    sales.flatMap(({ ago, revenueCents }) =>
      items.map((item) => ({
        id: `${item.id}-${ago}`,
        restaurant_id: restaurantId,
        menu_item_id: item.id,
        date: utcDateDaysAgo(ago),
        total_quantity: 1,
        total_revenue_cents: revenueCents,
        total_orders: 1,
        menu_items: { name: item.name, category: item.category },
      })),
    ),
  );
};

/** Three orders on each day. Each one holds many items. */
const seedOrders = (restaurantId: string) =>
  server.seed(
    'orders',
    DAYS_AGO.flatMap((ago) =>
      [9, 12, 23].map((hour) => ({
        id: `${restaurantId}-order-${ago}-${hour}`,
        restaurant_id: restaurantId,
        ordered_at: `${utcDateDaysAgo(ago)}T${pad(hour).slice(-2)}:30:00.000Z`,
      })),
    ),
  );

const TOTAL_CENTS = ITEMS * DAYS_AGO.length * REVENUE_CENTS;
const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((n, row) => n + pick(row), 0);

beforeEach(() => {
  server.reset();
  seedRestaurant(REST, everyDay(REVENUE_CENTS));
  seedOrders(REST);
  seedRestaurant('other-tenant', everyDay(777));
  seedOrders('other-tenant');
});

it('margins cover every item and every sale', async () => {
  const { summary } = await analyzeMargins(REST);
  expect(summary.analyzedItems).toBe(ITEMS);
  expect(summary.totalProfitCents).toBe(ITEMS * DAYS_AGO.length * 600);
});

it('insights read every daily summary and count each order once', async () => {
  const { rows, meta } = await fetchInsightInputs(REST);
  expect(sum(rows, (r) => r.total_revenue_cents ?? 0)).toBe(TOTAL_CENTS);
  expect(meta).toMatchObject({ daysWithData: 2, itemsAnalyzed: ITEMS, ordersAnalyzed: 6 });
});

it('chat context covers every sale and counts each order once', async () => {
  const { context, meta } = await buildChatContext(REST, 'Test');
  expect(context.daily_revenue).toEqual([
    expect.objectContaining({ date: utcDateDaysAgo(8), revenue: '$7,200.00', orders: 3 }),
    expect.objectContaining({ date: utcDateDaysAgo(1), revenue: '$7,200.00', orders: 3 }),
  ]);
  expect(context.restaurant_totals.last_14_days).toEqual({ revenue: '$14,400.00', orders: 6, average_order: '$2,400.00' });
  expect(context.category_breakdown_30d).toEqual([
    { category: 'Mains', revenue: '$14,400.00', units: 2400, item_count: ITEMS },
  ]);
  expect(meta).toMatchObject({ orders_count: 6, menu_items_count: ITEMS, days_count: 2 });
});

it('forecast inputs hold the whole menu and all of its history', async () => {
  const { menuItems, summaries } = await fetchForecastInputs(REST);
  expect(new Set(menuItems.map((m) => m.id)).size).toBe(ITEMS);
  expect(sum(summaries, (s) => s.total_revenue_cents)).toBe(TOTAL_CENTS);
});

it('alerts compare full weeks, so steady items raise none', async () => {
  // This week sits between two days of last week, so a read cut short at either
  // end sees last week's sales and none from this week.
  server.reset();
  seedRestaurant(REST, [
    { ago: 9, revenueCents: 600 },
    { ago: 1, revenueCents: 1200 },
    { ago: 8, revenueCents: 600 },
  ]);
  await generateAlerts(REST);
  expect(server.rows('alerts')).toEqual([]);
});
