import { supabase } from '../db';
import { toUtcDateString, utcDateDaysAgo } from '../lib/dates';
import { formatCents } from '../lib/formatCents';
import { selectAllPaged } from '../lib/selectAllPaged';
import { fetchDailyOrderCounts } from './dailyOrderCounts';
import {
  buildSalesFigures,
  DateRange,
  DayFigures,
  ItemFigures,
  SalesFigures,
  SalesRow,
  totalRanges,
} from './salesFigures';

export interface ChatContextMeta {
  /** Days with sales. */
  days_count: number;
  orders_count: number;
  menu_items_count: number;
  date_range: { from: string; to: string };
}

export interface ChatContext {
  restaurant: { name: string };
  date_range: { from: string; to: string };
  today: string;
  /** Oldest first. A weekend that includes today is left out. */
  weekends: Array<DateRange & { friday_before: string }>;
  period_dates: SalesFigures['dates'];
  restaurant_totals: SalesFigures['restaurant'];
  average_by_weekday: SalesFigures['average_by_weekday'];
  daily_revenue: DayFigures[];
  top_items_by_revenue_30d: ItemFigures[];
  bottom_items_by_revenue_30d: ItemFigures[];
  category_breakdown_30d: Array<{ category: string; revenue: string; units: number; item_count: number }>;
  recent_alerts: Array<{ type: string; created_at: string }>;
}

export async function buildChatContext(
  restaurantId: string,
  restaurantName: string,
): Promise<{
  context: ChatContext;
  meta: ChatContextMeta;
  /** Totals for any dates in the context, for questions the fixed periods do not answer. */
  totalFor: (ranges: DateRange[], itemName?: string) => ReturnType<typeof totalRanges>;
}> {
  const now = new Date();
  const today = toUtcDateString(now);
  const date_range = { from: utcDateDaysAgo(30, now), to: today };

  const rows = await selectAllPaged<SalesRow>((from, to) =>
    supabase
      .from('daily_summaries')
      .select('menu_item_id, date, total_quantity, total_revenue_cents, menu_items(name, category)')
      .eq('restaurant_id', restaurantId)
      .gte('date', date_range.from)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );
  const orderCounts = await fetchDailyOrderCounts(restaurantId, date_range.from);
  const figures = buildSalesFigures(rows, orderCounts, now);

  // Like the item figures, this leaves out today and deleted items.
  const categories = new Map<string, { cents: number; units: number; items: Set<string> }>();
  for (const row of rows) {
    if (row.date === today || !row.menu_item_id || !row.menu_items) continue;
    const name = row.menu_items.category ?? 'Uncategorized';
    const category = categories.get(name) ?? { cents: 0, units: 0, items: new Set<string>() };
    category.cents += row.total_revenue_cents ?? 0;
    category.units += row.total_quantity ?? 0;
    category.items.add(row.menu_item_id);
    categories.set(name, category);
  }

  const { data: alerts } = await supabase
    .from('alerts')
    .select('type, created_at')
    .eq('restaurant_id', restaurantId)
    .order('created_at', { ascending: false })
    .limit(10);

  const context: ChatContext = {
    restaurant: { name: restaurantName },
    date_range,
    // The model works out weekdays wrongly, and then answers about the wrong weekend.
    today: `${today} (${now.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })})`,
    weekends: [21, 14, 7, 0].map((weeksBack) => {
      const sunday = (now.getUTCDay() || 7) + weeksBack;
      return {
        from: utcDateDaysAgo(sunday + 1, now),
        to: utcDateDaysAgo(sunday, now),
        friday_before: utcDateDaysAgo(sunday + 2, now),
      };
    }),
    period_dates: figures.dates,
    restaurant_totals: figures.restaurant,
    average_by_weekday: figures.average_by_weekday,
    daily_revenue: figures.daily_totals,
    top_items_by_revenue_30d: figures.items.slice(0, 15),
    bottom_items_by_revenue_30d: figures.items.slice(-10).reverse(),
    category_breakdown_30d: Array.from(categories)
      .sort(([, a], [, b]) => b.cents - a.cents)
      .map(([category, { cents, units, items }]) => ({
        category,
        revenue: formatCents(cents),
        // Items sold by weight have decimal quantities, and adding floats leaves noise.
        units: Math.round(units * 100) / 100,
        item_count: items.size,
      })),
    recent_alerts: (alerts ?? []).map((a) => ({ type: a.type, created_at: a.created_at })),
  };

  const meta: ChatContextMeta = {
    days_count: figures.daily_totals.length,
    orders_count: figures.daily_totals.reduce((sum, d) => sum + d.orders, 0),
    menu_items_count: figures.items.length,
    date_range,
  };

  return { context, meta, totalFor: (ranges, itemName) => totalRanges(rows, orderCounts, ranges, itemName, now) };
}
