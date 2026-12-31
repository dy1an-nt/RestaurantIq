/** Return shapes of the SQL functions in migrations 028 and 037. */

/** channel_sales(p_restaurant_id, p_since) */
export interface ChannelSales {
  /** Every order in the window, with or without items, counted by source. */
  orders: { source: string; order_count: number }[];
  items: { menu_item_id: string; source: string; units: number; gross_cents: number }[];
}

/** One row of hourly_sales(p_restaurant_id, p_from, p_to). Day 0 is Sunday, UTC. */
export interface HourlySales {
  day: number;
  hour: number;
  revenue_cents: number;
  orders: number;
}

/** One row of daily_order_counts(p_restaurant_id, p_from). `day` is a UTC date. */
export interface DailyOrderCount {
  day: string;
  order_count: number;
}
