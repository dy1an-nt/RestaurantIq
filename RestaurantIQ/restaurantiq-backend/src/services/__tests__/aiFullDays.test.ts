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
  it('lists full weekends, ending with last weekend', async () => {
    const weekendsOn = async (now: string) => {
      jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
      try {
        return (await buildChatContext(REST, 'Test')).context.weekends;
      } finally {
        jest.useRealTimers();
      }
    };
    const lastTwo = [
      { from: '2026-12-19', to: '2026-12-20', friday_before: '2026-12-18' },
      { from: '2026-12-26', to: '2026-12-27', friday_before: '2026-12-25' },
    ];
    expect((await weekendsOn('2026-12-28T00:30:00Z')).slice(-2)).toEqual(lastTwo); // Monday
    expect((await weekendsOn('2027-01-01T12:00:00Z')).slice(-2)).toEqual(lastTwo); // Friday
    expect((await weekendsOn('2027-01-03T23:30:00Z')).slice(-2)).toEqual(lastTwo); // Sunday
  });

  it('keeps today, marked as unfinished', async () => {
    seedDays([1, 0]);
    const { context } = await buildChatContext(REST, 'Test');
    const weekday = expect.any(String);
    expect(context.daily_revenue).toEqual([
      { date: utcDateDaysAgo(1), weekday, revenue: '$10.00', orders: 1 },
      { date: utcDateDaysAgo(0), weekday, revenue: '$10.00', orders: 1, unfinished: true },
    ]);
    // Every total leaves today out.
    expect(context.restaurant_totals.last_7_days).toMatchObject({ revenue: '$10.00', orders: 1 });
    expect(context.top_items_by_revenue_30d[0].last_30_days).toEqual({ revenue: '$10.00', units: 1 });
    expect(context.category_breakdown_30d).toEqual([{ category: 'Mains', revenue: '$10.00', units: 1, item_count: 1 }]);
  });
});

const copy = { captions: ['Soup.'], hashtags: [], promoIdeas: [{ title: 'Soup night', description: '$2 off on Mondays.' }] };

describe('marketing trend', () => {
  /** The sales trend line Claude is given for an item earning `centsOn(daysAgo)` a day. */
  const trend = async (centsOn: (daysAgo: number) => number) => {
    createMock.mockResolvedValue({ content: [{ type: 'tool_use', input: copy }] });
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
      otherItems: [],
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

it('asks for marketing copy again when it comes back in the wrong shape', async () => {
  const item = { name: 'Soup', category: 'Mains', price_cents: 1000 };
  const generate = () =>
    generateMarketingCopy({ item, tone: 'casual', platform: 'x', summaries: [], alerts: [], otherItems: [] });
  const reply = (input: unknown) => ({ content: [{ type: 'tool_use', input }] });
  const broken = reply({ ...copy, captions: '["Soup."],["More soup."]' });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);

  createMock.mockResolvedValueOnce(broken).mockResolvedValueOnce(reply(copy));
  expect(await generate()).toEqual(copy);

  createMock.mockResolvedValueOnce(broken).mockResolvedValueOnce(broken);
  await expect(generate()).rejects.toThrow('expected shape');
});

it('gives marketing the rest of the menu and returns hashtags that post whole', async () => {
  const hashtags = ['#comfort food', "chef's-pick", 'Crème_Brûlée', 'नमस्ते', '#', ' '];
  createMock.mockResolvedValueOnce({ content: [{ type: 'tool_use', input: { ...copy, hashtags } }] });
  const result = await generateMarketingCopy({
    item: { name: 'Soup', category: 'Mains', price_cents: 1000 },
    tone: 'casual',
    platform: 'x',
    summaries: [],
    alerts: [],
    otherItems: ['Bread', 'Iced Tea'],
  });
  expect(result.hashtags).toEqual(['comfortfood', 'chefspick', 'Crème_Brûlée', 'नमस्ते']);
  expect(createMock.mock.lastCall[0].messages[0].content).toContain('Rest of the menu: Bread, Iced Tea');
});

it('drops promo ideas that quote more than the item costs, and asks again if none are left', async () => {
  const idea = (description: string) => ({ title: 'Deal', description });
  const reply = (...promoIdeas: unknown[]) => ({ content: [{ type: 'tool_use', input: { ...copy, promoIdeas } }] });
  const generate = (price_cents: number) =>
    generateMarketingCopy({
      item: { name: 'Soup', category: 'Mains', price_cents },
      tone: 'casual',
      platform: 'x',
      summaries: [],
      alerts: [],
      otherItems: ['Bread'],
    });
  const bundle = idea('Soup and Bread for $12.50, saves $2.');
  const fair = idea('Soup is $8 on Mondays, or the usual $10.00 with $2 off Bread.');

  createMock.mockResolvedValueOnce(reply(bundle, fair));
  expect((await generate(1000)).promoIdeas).toEqual([fair]);

  createMock.mockResolvedValueOnce(reply(bundle)).mockResolvedValueOnce(reply(fair));
  expect((await generate(1000)).promoIdeas).toEqual([fair]);

  // The captions are still worth showing.
  createMock.mockResolvedValueOnce(reply(bundle)).mockResolvedValueOnce(reply(bundle));
  expect(await generate(1000)).toEqual({ ...copy, promoIdeas: [] });

  // So is the first answer when the second try fails.
  createMock.mockResolvedValueOnce(reply(bundle)).mockRejectedValueOnce(new Error('overloaded'));
  expect(await generate(1000)).toEqual({ ...copy, promoIdeas: [] });

  // A discount can be more than a cheap item costs.
  const discount = idea('$12.50 off a table order with Soup.');
  createMock.mockResolvedValueOnce(reply(discount));
  expect((await generate(1000)).promoIdeas).toEqual([discount]);

  // Square items priced at the till are stored as 0, so there is nothing to compare with.
  createMock.mockResolvedValueOnce(reply(fair));
  expect((await generate(0)).promoIdeas).toEqual([fair]);
});
