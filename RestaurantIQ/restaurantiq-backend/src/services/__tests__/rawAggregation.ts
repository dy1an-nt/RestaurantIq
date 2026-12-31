/**
 * The Node grouping that migration 028 replaced, kept as the reference
 * implementation for tests. analyticsFunctions.dbtest.ts checks the SQL
 * functions against it on a real Postgres, and the in-memory fakes use it to
 * answer the same rpc() calls.
 */
import { lineCents } from '../../lib/lineCents';
import type { ChannelSales, DailyOrderCount, HourlySales } from '../analyticsFunctions';

type Row = Record<string, any>;

export function aggregateChannelSales(
  orders: { id: string; source: string }[],
  orderItems: { order_id: string; menu_item_id: string | null; quantity: number; unit_price_cents: number }[],
): ChannelSales {
  const sourceByOrder = new Map(orders.map((o) => [o.id, o.source]));
  const counts = new Map<string, number>();
  for (const { source } of orders) counts.set(source, (counts.get(source) ?? 0) + 1);

  const items = new Map<string, ChannelSales['items'][number]>();
  for (const line of orderItems) {
    const source = sourceByOrder.get(line.order_id);
    if (!line.menu_item_id || source === undefined) continue;
    const key = `${line.menu_item_id}|${source}`;
    const row = items.get(key) ?? { menu_item_id: line.menu_item_id, source, units: 0, gross_cents: 0 };
    row.units += line.quantity;
    row.gross_cents += lineCents(line.quantity, line.unit_price_cents);
    items.set(key, row);
  }
  return {
    orders: Array.from(counts, ([source, order_count]) => ({ source, order_count })),
    items: Array.from(items.values()),
  };
}

/** One row per (day, hour) that has orders, in order of the earliest order in it. */
export function aggregateHourlySales(orders: { ordered_at: string; total_cents: number }[]): HourlySales[] {
  const cells = new Map<string, HourlySales>();
  const byTime = [...orders].sort((a, b) => Date.parse(a.ordered_at) - Date.parse(b.ordered_at));
  for (const order of byTime) {
    const d = new Date(order.ordered_at);
    const key = `${d.getUTCDay()}:${d.getUTCHours()}`;
    const cell = cells.get(key) ?? { day: d.getUTCDay(), hour: d.getUTCHours(), revenue_cents: 0, orders: 0 };
    cell.revenue_cents += order.total_cents;
    cell.orders += 1;
    cells.set(key, cell);
  }
  return Array.from(cells.values());
}

/** One row per UTC day that has orders, oldest first. */
export function aggregateDailyOrderCounts(orders: { ordered_at: string }[]): DailyOrderCount[] {
  const days = new Map<string, number>();
  for (const { ordered_at } of orders) {
    const day = new Date(ordered_at).toISOString().slice(0, 10);
    days.set(day, (days.get(day) ?? 0) + 1);
  }
  return Array.from(days, ([day, order_count]) => ({ day, order_count })).sort((a, b) =>
    a.day < b.day ? -1 : 1,
  );
}

/** Answers an rpc() call from in-memory tables, for the test fakes. */
export function fakeAnalyticsRpc(tables: Record<string, Row[]>, fn: string, args: Row): unknown {
  if (fn === 'sync_metrics') return emptySyncMetrics(tables, args);
  const inWindow = (tables.orders ?? []).filter(
    (o) =>
      o.restaurant_id === args.p_restaurant_id &&
      o.ordered_at >= (args.p_since ?? args.p_from) &&
      (args.p_to === undefined || o.ordered_at <= args.p_to),
  );
  if (fn === 'channel_sales') {
    return aggregateChannelSales(inWindow as any, (tables.order_items ?? []) as any);
  }
  if (fn === 'daily_order_counts') return aggregateDailyOrderCounts(inWindow as any);
  if (fn === 'hourly_sales') return aggregateHourlySales(inWindow as any);
  throw new Error(`fakeAnalyticsRpc: unknown function ${fn}`);
}

/**
 * sync_metrics for a restaurant with no jobs, which is all the route tests
 * need. metrics.dbtest.ts covers the arithmetic, so it is not repeated here.
 */
function emptySyncMetrics(tables: Record<string, Row[]>, args: Row): unknown {
  if ((tables.sync_jobs ?? []).some((j) => j.restaurant_id === args.p_restaurant_id)) {
    throw new Error('fakeAnalyticsRpc: sync_metrics over existing jobs is not modelled');
  }
  return {
    total_syncs: 0,
    successful_syncs: 0,
    failed_syncs: 0,
    average_duration_ms: 0,
    retry_count: 0,
    active_sync_count: 0,
    last_successful_sync_at: null,
    last_failed_sync_at: null,
  };
}
