/**
 * The Node grouping that migration 028 replaced, kept as the reference
 * implementation for tests. analyticsFunctions.dbtest.ts checks the SQL
 * functions against it on a real Postgres, and the in-memory fakes use it to
 * answer the same rpc() calls.
 */
import { lineCents } from '../../lib/lineCents';
import type { ChannelSales, HourlySales } from '../analyticsFunctions';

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

/** Answers an rpc() call from in-memory tables, for the test fakes. */
export function fakeAnalyticsRpc(tables: Record<string, Row[]>, fn: string, args: Row): unknown {
  const inWindow = (tables.orders ?? []).filter(
    (o) =>
      o.restaurant_id === args.p_restaurant_id &&
      o.ordered_at >= (args.p_since ?? args.p_from) &&
      (args.p_to === undefined || o.ordered_at <= args.p_to),
  );
  if (fn === 'channel_sales') {
    return aggregateChannelSales(inWindow as any, (tables.order_items ?? []) as any);
  }
  if (fn === 'hourly_sales') return aggregateHourlySales(inWindow as any);
  throw new Error(`fakeAnalyticsRpc: unknown function ${fn}`);
}
