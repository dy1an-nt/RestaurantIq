/**
 * The sales data sent to Claude has to fit its context window whatever the menu
 * size, and must hold finished totals in dollars.
 */
import { buildInsightsMessage, MAX_PROMPT_ITEMS } from '../insightsMessage';
import type { SalesRow } from '../salesFigures';
import { utcDateDaysAgo } from '../../lib/dates';

/** Item `i` earns `i + 1` dollars on each of the last 30 full days. */
const sales = (items: number): SalesRow[] =>
  Array.from({ length: 30 }, (_, d) =>
    Array.from({ length: items }, (_unused, i) => ({
      menu_item_id: `item-${i}`,
      date: utcDateDaysAgo(d + 1),
      total_quantity: 1,
      total_revenue_cents: (i + 1) * 100,
      menu_items: { name: `Item ${i}`, category: 'Mains' },
    })),
  ).flat();

const parse = (message: string) => JSON.parse(message.slice(message.indexOf('{')));

it('sends each total in dollars, and no amounts in cents', () => {
  const message = buildInsightsMessage(sales(3), new Map([[utcDateDaysAgo(1), 4]]));
  const sent = parse(message);
  expect(message).not.toContain('cents');
  expect(sent.restaurant.last_14_days).toEqual({ revenue: '$84.00', orders: 4, average_order: '$21.00' });
  expect(sent.items.map((i: any) => [i.name, i.last_14_days.revenue])).toEqual([
    ['Item 2', '$42.00'],
    ['Item 1', '$28.00'],
    ['Item 0', '$14.00'],
  ]);
  expect(sent.daily_totals).toHaveLength(30);
  expect(sent.daily_totals[29]).toMatchObject({ date: utcDateDaysAgo(1), revenue: '$6.00', orders: 4 });
});

it('keeps the best sellers of a very large menu, says so, and still totals every sale', () => {
  const message = buildInsightsMessage(sales(2000), new Map());
  const { items, restaurant } = parse(message);
  expect(items).toHaveLength(MAX_PROMPT_ITEMS);
  expect(items[0].name).toBe('Item 1999');
  expect(message).toContain('300 of 2000 items');
  expect(restaurant.last_7_days.revenue).toBe('$14,007,000.00'); // 7 days of 1 + 2 + … + 2000
  expect(message.length).toBeLessThan(250_000); // about 80,000 tokens of a 200,000 limit
});
