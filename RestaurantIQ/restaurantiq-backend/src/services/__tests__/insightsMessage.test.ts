/**
 * The sales data sent to Claude has to fit its context window whatever the menu
 * size, without losing sales from the totals.
 */
import { buildInsightsMessage, MAX_PROMPT_ROWS } from '../insightsMessage';
import type { SummaryRow } from '../anthropicService';

const day = (n: number) => new Date(Date.UTC(2026, 2, 1 + n)).toISOString().slice(0, 10);

/** Item `i` earns `i + 1` cents a day, so a higher number means a better seller. */
const sales = (items: number, days: number): SummaryRow[] =>
  Array.from({ length: days }, (_, d) =>
    Array.from({ length: items }, (_unused, i) => ({
      menu_item_id: `item-${i}`,
      date: day(d),
      total_quantity: 0.1,
      total_revenue_cents: i + 1,
      total_orders: 1,
      menu_items: { name: `Item ${i}`, category: 'Mains' },
    })),
  ).flat();

const total = (rows: Array<{ total_revenue_cents: number }>) =>
  rows.reduce((sum, r) => sum + r.total_revenue_cents, 0);
const parse = (message: string) => JSON.parse(message.slice(message.indexOf('{')));

it('sends one entry per item per day when that fits', () => {
  const rows = sales(30, 31);
  const sent = JSON.parse(buildInsightsMessage(rows));
  expect(sent).toHaveLength(930);
  expect(sent[0]).toEqual({
    date: '2026-03-01',
    menu_item_name: 'Item 0',
    menu_item_category: 'Mains',
    total_quantity: 0.1,
    total_revenue_cents: 1,
    total_orders: 1,
  });
});

it('groups a larger menu into 7-day periods that end on the latest day', () => {
  const rows = sales(80, 28);
  const { daily_totals, item_periods } = parse(buildInsightsMessage(rows));
  expect(item_periods).toHaveLength(80 * 4);
  expect(item_periods[0]).toEqual({
    period_start: '2026-03-01',
    period_end: '2026-03-07',
    menu_item_name: 'Item 0',
    menu_item_category: 'Mains',
    total_quantity: 0.7, // adding 0.1 seven times gives 0.7 only after rounding
    total_revenue_cents: 7,
    total_orders: 7,
  });
  expect(total(item_periods)).toBe(total(rows));
  expect(daily_totals).toHaveLength(28);
  expect(total(daily_totals)).toBe(total(rows));
});

it('uses 14-day periods when 7-day periods do not fit', () => {
  const rows = sales(300, 28);
  const { item_periods } = parse(buildInsightsMessage(rows));
  expect(item_periods).toHaveLength(300 * 2);
  expect(total(item_periods)).toBe(total(rows));
});

it('keeps the best sellers, and says so, when even that does not fit', () => {
  const rows = sales(2000, 28);
  const message = buildInsightsMessage(rows);
  const { daily_totals, item_periods } = parse(message);
  expect(item_periods.length).toBeLessThanOrEqual(MAX_PROMPT_ROWS);
  expect(item_periods.map((r: any) => r.menu_item_name)).toContain('Item 1999');
  expect(item_periods.map((r: any) => r.menu_item_name)).not.toContain('Item 0');
  expect(total(daily_totals)).toBe(total(rows));
  expect(message).toContain('500 of 2000 items');
});
