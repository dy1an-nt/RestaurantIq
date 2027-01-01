/**
 * What the AI features are given to compare. Today is still filling up, so a
 * model that reads it as a full day tells the owner steady sales are falling.
 */
jest.mock('../../db', () => {
  const { createFakePostgrest } = require('./fakePostgrest');
  const server = createFakePostgrest();
  return { supabase: server.client, __server: server };
});

const createMock = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  ...jest.requireActual('@anthropic-ai/sdk'),
  __esModule: true,
  default: class {
    messages = { create: (...args: unknown[]) => createMock(...args) };
  },
}));

import { buildChatContext } from '../chatDataContextBuilder';
import { fetchInsightInputs } from '../insightsService';
import { generateMarketingCopy } from '../marketingService';
import { utcDateDaysAgo } from '../../lib/dates';
import type { FakePostgrest } from './fakePostgrest';

const server = (jest.requireMock('../../db') as { __server: FakePostgrest }).__server;

const REST = 'rest-1';

/** One item with one order on each of the days given. */
const seedDays = (daysAgo: number[]) => {
  server.reset();
  server.seed(
    'daily_summaries',
    daysAgo.map((ago) => ({
      id: `day-${String(ago).padStart(2, '0')}`,
      restaurant_id: REST,
      menu_item_id: 'item-1',
      date: utcDateDaysAgo(ago),
      total_quantity: 1,
      total_revenue_cents: 1000,
      total_orders: 1,
      menu_items: { name: 'Soup', category: 'Mains' },
    })),
  );
  server.seed(
    'orders',
    daysAgo.map((ago) => ({
      id: `order-${ago}`,
      restaurant_id: REST,
      ordered_at: `${utcDateDaysAgo(ago)}T00:00:00.000Z`,
    })),
  );
};

describe('insights', () => {
  it('sends the 30 full days before today, and says so', async () => {
    seedDays([31, 30, 1, 0]);
    const { rows, meta } = await fetchInsightInputs(REST);
    expect(rows.map((r) => r.date)).toEqual([utcDateDaysAgo(30), utcDateDaysAgo(1)]);
    expect(meta).toMatchObject({
      rangeStart: utcDateDaysAgo(30),
      rangeEnd: utcDateDaysAgo(1),
      daysWithData: 2,
      ordersAnalyzed: 2,
    });
  });
});

describe('chat', () => {
  it('keeps today, marked as unfinished', async () => {
    seedDays([1, 0]);
    const { context } = await buildChatContext(REST, 'Test');
    expect(context.daily_revenue).toEqual([
      { date: utcDateDaysAgo(1), revenue_cents: 1000, orders: 1 },
      { date: utcDateDaysAgo(0), revenue_cents: 1000, orders: 1, unfinished: true },
    ]);
  });
});

describe('marketing trend', () => {
  /** The sales trend line Claude is given for an item earning `centsOn(daysAgo)` a day. */
  const trend = async (centsOn: (daysAgo: number) => number) => {
    createMock.mockResolvedValue({ content: [{ type: 'tool_use', input: {} }] });
    await generateMarketingCopy({
      item: { name: 'Soup', category: 'Mains', price_cents: 1000 },
      tone: 'casual',
      platform: 'instagram',
      summaries: Array.from({ length: 31 }, (_, i) => 30 - i)
        .filter((ago) => centsOn(ago) > 0)
        .map((ago) => ({
          date: utcDateDaysAgo(ago),
          total_quantity: 1,
          total_revenue_cents: centsOn(ago),
          total_orders: 1,
        })),
      alerts: [],
    });
    const message: string = createMock.mock.lastCall[0].messages[0].content;
    return message.match(/Sales trend: (.*)/)?.[1];
  };

  it('calls steady sales flat whatever today has sold', async () => {
    expect(await trend((ago) => (ago === 0 ? 0 : 1000))).toBe('flat');
    expect(await trend((ago) => (ago === 0 ? 20000 : 1000))).toBe('flat');
  });

  it('compares dates, so days with no sales count as zero', async () => {
    // Half as many selling days lately, at the same amount on each.
    expect(await trend((ago) => (ago <= 14 && ago % 2 === 0 ? 0 : 1000))).toBe('trending down');
  });

  it('compares days 1 to 14 with days 15 to 28', async () => {
    const trends = [];
    for (const day of [0, 1, 14, 15, 28, 29]) trends.push(await trend((ago) => (ago === day ? 6000 : 1000)));
    expect(trends).toEqual(['flat', 'trending up', 'trending up', 'trending down', 'trending down', 'flat']);
  });

  it('claims no trend until sales go back 28 days', async () => {
    expect(await trend((ago) => (ago <= 27 ? 1000 : 0))).toBe('not enough history');
    expect(await trend((ago) => (ago <= 28 ? 1000 : 0))).toBe('flat');
    expect(await trend(() => 0)).toBe('not enough history');
  });
});
