/**
 * Alerts compare the last 7 full days with the 7 before. Today is still filling
 * up, so counting it as a full day reports drops that did not happen.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('./fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

import { generateAlerts } from '../alertsService';
import { computeDemoFacts } from '../demo/demoCopy';
import { buildDemoDay, DEMO_MENU } from '../demo/demoDataset';
import { lineCents } from '../../lib/lineCents';
import { utcDateDaysAgo } from '../../lib/dates';
import type { FakePostgrest } from './fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const REST = 'rest-1';

const summary = (itemId: string, name: string, ago: number, cents: number) => ({
  id: `${itemId}-${String(ago).padStart(2, '0')}`,
  restaurant_id: REST,
  menu_item_id: itemId,
  date: utcDateDaysAgo(ago),
  total_quantity: 1,
  total_revenue_cents: cents,
  menu_items: { name },
});

/** Seeds one item that earns `centsOn(daysAgo)` each day and returns the alert types raised. */
const alertsFor = async (centsOn: (daysAgo: number) => number): Promise<string[]> => {
  server.reset();
  server.seed(
    'daily_summaries',
    Array.from({ length: 21 }, (_, ago) => ago)
      .filter((ago) => centsOn(ago) > 0)
      .map((ago) => summary('item-1', 'Soup', ago, centsOn(ago))),
  );
  await generateAlerts(REST);
  return server.rows('alerts').map((a) => a.type);
};

it('does not report a small dip as a 20% drop because today has just started', async () => {
  expect(await alertsFor((ago) => (ago === 0 ? 0 : ago <= 7 ? 900 : 1000))).toEqual([]);
});

it('still reports a real drop', async () => {
  expect(await alertsFor((ago) => (ago === 0 ? 0 : ago <= 7 ? 750 : 1000))).toEqual(['trending_down']);
});

it('compares days 1 to 7 with days 8 to 14', async () => {
  const busyOn = (day: number) => alertsFor((ago) => (ago === day ? 6000 : 1000));
  expect(await busyOn(0)).toEqual([]);
  expect(await busyOn(7)).toEqual([]);
  expect(await busyOn(8)).toEqual(['trending_down']);
  expect(await busyOn(14)).toEqual(['trending_down']);
  expect(await busyOn(15)).toEqual([]);
});

it('reports zero sales only when the item has not sold today either', async () => {
  expect(await alertsFor((ago) => (ago >= 8 ? 1000 : 0))).toEqual(['no_sales']);
  expect(await alertsFor((ago) => (ago >= 8 || ago === 0 ? 1000 : 0))).toEqual([]);
});

it('raises the demo alert with the figures the demo insight quotes', async () => {
  server.reset();
  for (let ago = 0; ago < 21; ago++) {
    const cents = new Map<string, number>();
    for (const { items } of buildDemoDay(utcDateDaysAgo(ago))) {
      for (const line of items) {
        const id = line.menu_item_external_id as string;
        cents.set(id, (cents.get(id) ?? 0) + lineCents(line.quantity, line.unit_price_cents));
      }
    }
    server.seed(
      'daily_summaries',
      DEMO_MENU.filter((i) => cents.has(i.external_id)).map((i) =>
        summary(i.external_id, i.name, ago, cents.get(i.external_id) as number),
      ),
    );
  }
  await generateAlerts(REST);

  const { sliding } = computeDemoFacts(new Date());
  const alert = server
    .rows('alerts')
    .find((a) => a.type === 'trending_down' && a.menu_item_id === sliding.item.external_id);
  expect(alert?.metadata).toEqual({
    currentRevenueCents: sliding.currentCents,
    priorRevenueCents: sliding.priorCents,
    declinePercent: sliding.declinePercent,
  });
});
