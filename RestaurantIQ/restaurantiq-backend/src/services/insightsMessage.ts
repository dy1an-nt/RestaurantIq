import type { SummaryRow } from './anthropicService';

/** Most entries sent to the model, about 90,000 tokens of a 200,000 limit. */
export const MAX_PROMPT_ROWS = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Tried in order. 14 days matches the two-week comparison the prompt asks for. */
const PERIOD_DAYS = [7, 14];

interface Period {
  period_start: string;
  period_end: string;
  menu_item_name: string;
  menu_item_category: string;
  total_quantity: number;
  total_revenue_cents: number;
  total_orders: number;
}

const describeItem = (row: SummaryRow) => ({
  menu_item_name: row.menu_items?.name ?? 'Unknown',
  menu_item_category: row.menu_items?.category ?? 'Unknown',
});

const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/** Items sold by weight have decimal quantities, and adding floats leaves noise. */
const roundQuantity = (n: number) => Math.round(n * 1000) / 1000;

/** Totals per item for each `days`-day period, counting back from the latest date. */
function groupByPeriod(rows: SummaryRow[], days: number): Map<string, Period[]> {
  const latest = rows.reduce((max, r) => (r.date > max ? r.date : max), rows[0].date);
  const periods = new Map<string, Map<number, Period>>();
  for (const row of rows) {
    const itemKey = row.menu_item_id ?? '';
    const age = Math.floor((Date.parse(latest) - Date.parse(row.date)) / DAY_MS / days);
    const byAge = periods.get(itemKey) ?? new Map<number, Period>();
    const period = byAge.get(age) ?? {
      period_start: shiftDate(latest, -days * (age + 1) + 1),
      period_end: shiftDate(latest, -days * age),
      ...describeItem(row),
      total_quantity: 0,
      total_revenue_cents: 0,
      total_orders: 0,
    };
    period.total_quantity = roundQuantity(period.total_quantity + row.total_quantity);
    period.total_revenue_cents += row.total_revenue_cents;
    period.total_orders += row.total_orders;
    byAge.set(age, period);
    periods.set(itemKey, byAge);
  }
  return new Map(Array.from(periods, ([key, byAge]) => [key, Array.from(byAge.values())]));
}

function totalByDay(rows: SummaryRow[]) {
  const days = new Map<string, { date: string; total_quantity: number; total_revenue_cents: number }>();
  for (const row of rows) {
    const day = days.get(row.date) ?? { date: row.date, total_quantity: 0, total_revenue_cents: 0 };
    day.total_quantity = roundQuantity(day.total_quantity + row.total_quantity);
    day.total_revenue_cents += row.total_revenue_cents;
    days.set(row.date, day);
  }
  return Array.from(days.values());
}

const countEntries = (items: Period[][]) => items.reduce((n, periods) => n + periods.length, 0);
const revenueOf = (periods: Period[]) => periods.reduce((n, p) => n + p.total_revenue_cents, 0);

/**
 * The sales data for the insights prompt: one entry per item per day when that
 * fits. A larger menu is sent as totals per item for longer periods, plus the
 * whole restaurant's total for each day, so no sales are left out of the totals.
 */
export function buildInsightsMessage(summaries: SummaryRow[]): string {
  if (summaries.length <= MAX_PROMPT_ROWS) {
    return JSON.stringify(
      summaries.map((s) => ({
        date: s.date,
        ...describeItem(s),
        total_quantity: s.total_quantity,
        total_revenue_cents: s.total_revenue_cents,
        total_orders: s.total_orders,
      })),
      null,
      2,
    );
  }

  let days = PERIOD_DAYS[0];
  let items: Period[][] = [];
  for (days of PERIOD_DAYS) {
    items = Array.from(groupByPeriod(summaries, days).values());
    if (countEntries(items) <= MAX_PROMPT_ROWS) break;
  }

  const itemCount = items.length;
  if (countEntries(items) > MAX_PROMPT_ROWS) {
    items.sort((a, b) => revenueOf(b) - revenueOf(a));
    const kept: Period[][] = [];
    let entries = 0;
    for (const periods of items) {
      if (entries + periods.length > MAX_PROMPT_ROWS) break;
      kept.push(periods);
      entries += periods.length;
    }
    items = kept;
  }

  const firstDate = summaries.reduce((min, r) => (r.date < min ? r.date : min), summaries[0].date);
  const notes = [
    'This menu is too large to list every item for every day, so the data is an object, not an array.',
    `item_periods has each item's totals for ${days}-day periods. An item has no entry for a period with no sales.`,
    `Sales start on ${firstDate}, so a period that starts earlier covers fewer days. Do not compare its totals with a full period.`,
    'daily_totals has the whole restaurant for each day.',
  ];
  if (items.length < itemCount) {
    notes.push(
      `item_periods covers only the ${items.length} of ${itemCount} items with the most revenue. Do not call an item missing from it unsold.`,
    );
  }
  const data = { daily_totals: totalByDay(summaries), item_periods: items.flat() };
  return `${notes.join('\n')}\n\n${JSON.stringify(data, null, 2)}`;
}
