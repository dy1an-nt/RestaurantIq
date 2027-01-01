import { supabase } from '../db';
import { toUtcDateString, utcDateDaysAgo } from '../lib/dates';
import { selectAllPaged } from '../lib/selectAllPaged';
import { fetchDailyOrderCounts } from './dailyOrderCounts';

interface DailyRevenueRow {
  date: string;
  total_revenue_cents: number | null;
}

interface ItemSummaryRow {
  menu_item_id: string | null;
  total_revenue_cents: number | null;
  total_quantity: number | null;
  menu_items: unknown;
}

export interface ChatContextMeta {
  summaries_count: number;
  orders_count: number;
  menu_items_count: number;
  date_range: { from: string; to: string };
}

export interface ChatContext {
  restaurant: { name: string };
  date_range: { from: string; to: string };
  /** `unfinished` marks today, whose sales are still coming in. */
  daily_revenue: Array<{ date: string; revenue_cents: number; orders: number; unfinished?: true }>;
  top_items_by_revenue_30d: Array<{ name: string; category: string; revenue_cents: number; units: number }>;
  bottom_items_by_revenue_30d: Array<{ name: string; category: string; revenue_cents: number; units: number }>;
  category_breakdown_30d: Array<{ category: string; revenue_cents: number; units: number; item_count: number }>;
  recent_alerts: Array<{ type: string; created_at: string }>;
}

export async function buildChatContext(
  restaurantId: string,
  restaurantName: string,
): Promise<{ context: ChatContext; meta: ChatContextMeta }> {
  const today = new Date();
  const sinceStr = utcDateDaysAgo(28, today);
  const todayStr = toUtcDateString(today);
  const since30Str = utcDateDaysAgo(30, today);

  // Daily revenue (28 days)
  const dailySummaries = await selectAllPaged<DailyRevenueRow>((from, to) =>
    supabase
      .from('daily_summaries')
      .select('date, total_revenue_cents')
      .eq('restaurant_id', restaurantId)
      .gte('date', sinceStr)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );
  const orderCounts = await fetchDailyOrderCounts(restaurantId, sinceStr);

  // Item-level aggregations for top/bottom (30 days)
  const itemSummaries = await selectAllPaged<ItemSummaryRow>((from, to) =>
    supabase
      .from('daily_summaries')
      .select('menu_item_id, total_revenue_cents, total_quantity, menu_items(name, category)')
      .eq('restaurant_id', restaurantId)
      .gte('date', since30Str)
      .not('menu_item_id', 'is', null)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );

  // Aggregate per item
  const itemMap = new Map<string, { name: string; category: string; revenue: number; units: number }>();
  for (const row of itemSummaries) {
    if (!row.menu_item_id) continue;
    const miRaw = row.menu_items;
    const mi = Array.isArray(miRaw) ? (miRaw[0] as { name: string; category: string } | undefined) : (miRaw as { name: string; category: string } | null);
    if (!mi) continue;
    const existing = itemMap.get(row.menu_item_id) ?? {
      name: mi.name,
      category: mi.category ?? '',
      revenue: 0,
      units: 0,
    };
    existing.revenue += row.total_revenue_cents ?? 0;
    existing.units += row.total_quantity ?? 0;
    itemMap.set(row.menu_item_id, existing);
  }

  const allItems = Array.from(itemMap.values()).map((i) => ({
    name: i.name,
    category: i.category,
    revenue_cents: i.revenue,
    units: i.units,
  }));

  const sortedByRevenue = [...allItems].sort((a, b) => b.revenue_cents - a.revenue_cents);
  const top_items = sortedByRevenue.slice(0, 15);
  const bottom_items = sortedByRevenue.slice(-10).reverse();

  // Category breakdown
  const catMap = new Map<string, { revenue: number; units: number; item_count: Set<string> }>();
  for (const row of itemSummaries) {
    const miRaw2 = row.menu_items;
    const mi2 = Array.isArray(miRaw2) ? (miRaw2[0] as { name: string; category: string } | undefined) : (miRaw2 as { name: string; category: string } | null);
    const cat = mi2?.category ?? 'Uncategorized';
    const existing = catMap.get(cat) ?? { revenue: 0, units: 0, item_count: new Set() };
    existing.revenue += row.total_revenue_cents ?? 0;
    existing.units += row.total_quantity ?? 0;
    if (row.menu_item_id) existing.item_count.add(row.menu_item_id);
    catMap.set(cat, existing);
  }
  const category_breakdown = Array.from(catMap.entries())
    .map(([category, v]) => ({
      category,
      revenue_cents: v.revenue,
      units: v.units,
      item_count: v.item_count.size,
    }))
    .sort((a, b) => b.revenue_cents - a.revenue_cents);

  // Recent alerts
  const { data: alerts } = await supabase
    .from('alerts')
    .select('type, created_at')
    .eq('restaurant_id', restaurantId)
    .order('created_at', { ascending: false })
    .limit(10);

  // Aggregate daily revenue
  const dailyRevMap = new Map<string, number>();
  for (const row of dailySummaries) {
    dailyRevMap.set(row.date, (dailyRevMap.get(row.date) ?? 0) + (row.total_revenue_cents ?? 0));
  }
  const daily_revenue = Array.from(dailyRevMap.entries())
    .map(([date, revenue_cents]) => ({
      date,
      revenue_cents,
      orders: orderCounts.get(date) ?? 0,
      ...(date === todayStr ? { unfinished: true as const } : {}),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const context: ChatContext = {
    restaurant: { name: restaurantName },
    date_range: { from: sinceStr, to: todayStr },
    daily_revenue,
    top_items_by_revenue_30d: top_items,
    bottom_items_by_revenue_30d: bottom_items,
    category_breakdown_30d: category_breakdown,
    recent_alerts: (alerts ?? []).map((a) => ({ type: a.type, created_at: a.created_at })),
  };

  const meta: ChatContextMeta = {
    summaries_count: dailySummaries.length,
    orders_count: daily_revenue.reduce((sum, d) => sum + d.orders, 0),
    menu_items_count: itemMap.size,
    date_range: { from: sinceStr, to: todayStr },
  };

  return { context, meta };
}
