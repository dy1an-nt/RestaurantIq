import { supabase } from '../db';
import type { DailyOrderCount } from './analyticsFunctions';

/**
 * Orders per UTC day since `fromDate` (YYYY-MM-DD, inclusive).
 *
 * daily_summaries cannot answer this. Its total_orders is counted per item, so
 * adding it up counts an order with three items three times.
 */
export async function fetchDailyOrderCounts(
  restaurantId: string,
  fromDate: string,
): Promise<Map<string, number>> {
  const { data, error } = await supabase.rpc('daily_order_counts', {
    p_restaurant_id: restaurantId,
    p_from: `${fromDate}T00:00:00.000Z`,
  });
  if (error) throw new Error(`Failed to count orders: ${error.message}`);
  return new Map((data as DailyOrderCount[]).map((d) => [d.day, d.order_count]));
}
