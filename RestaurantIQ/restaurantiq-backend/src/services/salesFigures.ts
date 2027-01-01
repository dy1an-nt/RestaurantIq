import { toUtcDateString, utcDateDaysAgo } from '../lib/dates';
import { formatCents } from '../lib/formatCents';

/**
 * Finished sales figures for Claude prompts.
 *
 * Claude adds up long lists wrongly and mixes up cents and dollars, so every
 * total and comparison an answer needs is worked out here and written the way it
 * should be quoted. Periods end yesterday, because today's sales are still
 * coming in.
 */

/** A `daily_summaries` row. `menu_items` is null once the item has been deleted. */
export interface SalesRow {
  menu_item_id: string | null;
  date: string;
  total_quantity: number | null;
  total_revenue_cents: number | null;
  menu_items: { name: string; category: string | null } | null;
}

interface Period {
  revenue: string;
  orders?: number;
  average_order?: string;
  units?: number;
}

/** A change is left out when sales do not go back far enough for a fair comparison. */
export interface Comparison {
  last_7_days: Period;
  previous_7_days?: Period;
  change_7_days?: string;
  last_14_days: Period;
  previous_14_days?: Period;
  change_14_days?: string;
  last_30_days: Period;
}

export interface ItemFigures extends Comparison {
  name: string;
  category: string;
  average_price?: string;
}

export interface DayFigures {
  date: string;
  weekday: string;
  revenue: string;
  orders: number;
  /** Left out for today, and until there are two full weeks of sales. */
  change_from_weekday_average?: string;
  /** Marks today, whose sales are still coming in. */
  unfinished?: true;
}

export interface SalesFigures {
  dates: Record<'last_7_days' | 'previous_7_days' | 'last_14_days' | 'previous_14_days' | 'last_30_days', string>;
  restaurant: Comparison;
  average_by_weekday: Array<{ weekday: string; revenue: string; orders: number }>;
  /** Each day that had sales, oldest first. */
  daily_totals: DayFigures[];
  /** Best seller first, by revenue over the last 30 days. */
  items: ItemFigures[];
}

/** Revenue and units or orders for one day, `ago` days before today. */
interface Sale {
  ago: number;
  cents: number;
  count: number;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const itemKey = (name: string) => name.trim().toLowerCase();
const weekdayOf = (date: string): string => WEEKDAYS[new Date(date).getUTCDay()];

/** Items sold by weight have decimal quantities, and adding floats leaves noise. */
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

const total = (sales: Sale[], from: number, to: number) =>
  sales.reduce(
    (sum, s) => (s.ago >= from && s.ago <= to ? { cents: sum.cents + s.cents, count: sum.count + s.count } : sum),
    { cents: 0, count: 0 },
  );

/** e.g. `+$364.00 (+16.9%)`. There is no percentage when there were no earlier sales. */
const describeChange = (current: number, previous: number): string => {
  const sign = (n: number) => (n > 0 ? '+' : '');
  const difference = current - previous;
  const amount = `${sign(difference)}${formatCents(difference)}`;
  if (previous <= 0) return amount;
  const percent = round((difference / previous) * 100, 1);
  return `${amount} (${sign(percent)}${percent}%)`;
};

function compare(sales: Sale[], countName: 'orders' | 'units', daysOfHistory: number): Comparison {
  const period = (from: number, to: number): Period => {
    const { cents, count } = total(sales, from, to);
    return {
      revenue: formatCents(cents),
      [countName]: round(count, 2),
      ...(countName === 'orders' && count > 0 && { average_order: formatCents(Math.round(cents / count)) }),
    };
  };
  const change = (days: number) =>
    describeChange(total(sales, 1, days).cents, total(sales, days + 1, days * 2).cents);

  return {
    last_7_days: period(1, 7),
    ...(daysOfHistory >= 14 && { previous_7_days: period(8, 14), change_7_days: change(7) }),
    last_14_days: period(1, 14),
    ...(daysOfHistory >= 28 && { previous_14_days: period(15, 28), change_14_days: change(14) }),
    last_30_days: period(1, 30),
  };
}

/**
 * @param rows        Sales for at least the 30 full days before `now`. Today's may be included.
 * @param orderCounts Orders per day, from `fetchDailyOrderCounts`.
 */
export function buildSalesFigures(
  rows: SalesRow[],
  orderCounts: Map<string, number>,
  now: Date = new Date(),
): SalesFigures {
  const today = Date.parse(toUtcDateString(now));
  const daysAgo = (date: string) => Math.round((today - Date.parse(date)) / 86_400_000);
  const range = (from: number, to: number) => `${utcDateDaysAgo(from, now)} to ${utcDateDaysAgo(to, now)}`;

  const byItem = new Map<string, { name: string; category: string; sales: Sale[] }>();
  const allSales: Sale[] = Array.from(orderCounts, ([date, count]) => ({ ago: daysAgo(date), cents: 0, count }));
  for (const row of rows) {
    const ago = daysAgo(row.date);
    const cents = row.total_revenue_cents ?? 0;
    allSales.push({ ago, cents, count: 0 });
    if (!row.menu_item_id || !row.menu_items) continue;
    // By name, because totalRanges can only look an item up by name.
    const key = itemKey(row.menu_items.name);
    const item = byItem.get(key) ?? {
      name: row.menu_items.name,
      category: row.menu_items.category ?? 'Uncategorized',
      sales: [],
    };
    item.sales.push({ ago, cents, count: row.total_quantity ?? 0 });
    byItem.set(key, item);
  }

  const daysOfHistory = rows.reduce((max, row) => Math.max(max, daysAgo(row.date)), 0);

  // Whole weeks only, so that every weekday is averaged over the same number of days.
  const weeks = Math.min(4, Math.floor(daysOfHistory / 7));
  const averages = weeks === 0 ? [] : [7, 6, 5, 4, 3, 2, 1].map((ago) => {
    const sameWeekday = allSales.filter((s) => (s.ago - ago) % 7 === 0);
    const { cents, count } = total(sameWeekday, 1, weeks * 7);
    return {
      weekday: weekdayOf(utcDateDaysAgo(ago, now)),
      cents: Math.round(cents / weeks),
      orders: round(count / weeks, 1),
    };
  });

  const centsByDay = new Map<string, number>();
  for (const row of rows) {
    centsByDay.set(row.date, (centsByDay.get(row.date) ?? 0) + (row.total_revenue_cents ?? 0));
  }
  const daily_totals = Array.from(centsByDay)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, cents]): DayFigures => {
      const weekday = weekdayOf(date);
      const average = averages.find((a) => a.weekday === weekday);
      return {
        date,
        weekday,
        revenue: formatCents(cents),
        orders: orderCounts.get(date) ?? 0,
        ...(daysAgo(date) === 0
          ? { unfinished: true }
          : weeks >= 2 && average && { change_from_weekday_average: describeChange(cents, average.cents) }),
      };
    });

  const items = Array.from(byItem.values())
    .map((item) => ({ ...item, month: total(item.sales, 1, 30) }))
    .filter(({ month }) => month.cents > 0 || month.count > 0)
    .sort((a, b) => b.month.cents - a.month.cents)
    .map(({ name, category, sales, month }) => ({
      name,
      category,
      ...(month.count > 0 && { average_price: formatCents(Math.round(month.cents / month.count)) }),
      // From its own first sale, or a new item would always read as growth.
      ...compare(sales, 'units', Math.max(...sales.map((s) => s.ago))),
    }));

  return {
    dates: {
      last_7_days: range(7, 1),
      previous_7_days: range(14, 8),
      last_14_days: range(14, 1),
      previous_14_days: range(28, 15),
      last_30_days: range(30, 1),
    },
    restaurant: compare(allSales, 'orders', daysOfHistory),
    average_by_weekday: averages.map(({ weekday, cents, orders }) => ({
      weekday,
      revenue: formatCents(cents),
      orders,
    })),
    daily_totals,
    items,
  };
}

export interface DateRange {
  /** YYYY-MM-DD. Both days are included. */
  from: string;
  to: string;
}

export interface RangeTotal extends Partial<Period> {
  from: string;
  to: string;
  days_with_sales?: number;
  /** Says which dates the data covers, when the range goes outside them. */
  note?: string;
  /** Marks a range that includes today, whose sales are still coming in. */
  unfinished?: true;
  /** Only between full ranges of the same number of days. */
  change_from_range_before?: string;
}

const isDate = (value: string) => {
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
};

/**
 * Totals for dates the model chose, oldest first: orders for the whole
 * restaurant, or units for one item. A request it got wrong returns an error for
 * it to read, and dates without data are never reported as $0.
 */
export function totalRanges(
  rows: SalesRow[],
  orderCounts: Map<string, number>,
  ranges: DateRange[],
  itemName?: string,
  now: Date = new Date(),
): RangeTotal[] | { error: string } {
  if (!ranges.every(({ from, to }) => isDate(from) && isDate(to) && from <= to)) {
    return { error: 'Every range needs from and to as YYYY-MM-DD, with from on or before to.' };
  }
  const sold = itemName ? rows.filter((r) => r.menu_items && itemKey(r.menu_items.name) === itemKey(itemName)) : rows;
  if (itemName && sold.length === 0) return { error: `No sales found for an item named "${itemName}".` };

  const today = toUtcDateString(now);
  const firstDay = rows.reduce((first, r) => (r.date < first ? r.date : first), today);
  const label = (date: string) => `${date} (${weekdayOf(date)})`;
  const days = ({ from, to }: DateRange) => Date.parse(to) - Date.parse(from);
  const within = ({ from, to }: DateRange) => sold.filter((r) => r.date >= from && r.date <= to);
  const centsIn = (range: DateRange) => within(range).reduce((sum, r) => sum + (r.total_revenue_cents ?? 0), 0);
  const isFull = ({ from, to }: DateRange) => from >= firstDay && to < today;

  const inOrder = [...ranges].sort((a, b) => a.from.localeCompare(b.from));
  return inOrder.map((asked, i) => {
    const before = inOrder[i - 1];
    const range = {
      from: asked.from < firstDay ? firstDay : asked.from,
      to: asked.to > today ? today : asked.to,
    };
    const note =
      range.from !== asked.from || range.to !== asked.to
        ? { note: `The data only covers ${firstDay} to ${today}.` }
        : {};
    if (range.from > range.to) return { ...asked, ...note };

    const cents = centsIn(range);
    const orders = Array.from(orderCounts).reduce(
      (sum, [date, n]) => (date >= range.from && date <= range.to ? sum + n : sum),
      0,
    );
    return {
      from: label(range.from),
      to: label(range.to),
      ...note,
      ...(range.to === today && { unfinished: true as const }),
      revenue: formatCents(cents),
      ...(itemName
        ? { units: round(within(range).reduce((sum, r) => sum + (r.total_quantity ?? 0), 0), 2) }
        : { orders, ...(orders > 0 && { average_order: formatCents(Math.round(cents / orders)) }) }),
      days_with_sales: new Set(within(range).map((r) => r.date)).size,
      ...(before &&
        isFull(before) &&
        isFull(asked) &&
        days(before) === days(asked) && { change_from_range_before: describeChange(cents, centsIn(before)) }),
    };
  });
}
