import { supabase } from '../db';
import { utcDateDaysAgo } from '../lib/dates';
import { selectAllPaged } from '../lib/selectAllPaged';

export interface ForecastItem {
  menu_item_id: string;
  name: string;
  category: string;
  projected_units_next_7d: number;
  projected_revenue_next_7d_cents: number;
  actual_units_last_7d: number;
  actual_revenue_last_7d_cents: number;
  trend_direction: 'up' | 'down' | 'flat';
  percent_change: number;
  confidence: 'high' | 'medium' | 'low';
}

export interface InsufficientItem {
  menu_item_id: string;
  name: string;
  days_of_data: number;
}

export interface ForecastResult {
  items: ForecastItem[];
  insufficient_history_items: InsufficientItem[];
  trailing_days: number;
  projection_days: number;
}

interface SummaryRow {
  menu_item_id: string | null;
  date: string;
  total_quantity: number;
  total_revenue_cents: number;
}

interface MenuItemRow {
  id: string;
  name: string;
  category: string | null;
}

export interface ForecastInputs {
  menuItems: MenuItemRow[];
  summaries: SummaryRow[];
}

export async function fetchForecastInputs(restaurantId: string): Promise<ForecastInputs> {
  // Up to 56 days, enough for any supported trailingDays.
  const sinceStr = utcDateDaysAgo(56);

  const menuItems = await selectAllPaged<MenuItemRow>((from, to) =>
    supabase
      .from('menu_items')
      .select('id, name, category')
      .eq('restaurant_id', restaurantId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );

  const summaries = await selectAllPaged<SummaryRow>((from, to) =>
    supabase
      .from('daily_summaries')
      .select('menu_item_id, date, total_quantity, total_revenue_cents')
      .eq('restaurant_id', restaurantId)
      .gte('date', sinceStr)
      .not('menu_item_id', 'is', null)
      .order('date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );

  return { menuItems, summaries };
}

/**
 * Expected total for the `days` days after `values`, one value per day.
 *
 * Fits one trend line plus a usual level for each day of the week. A plain trend
 * line mistakes busy weekends for growth or decline, depending on where they fall
 * in the window. Needs at least two weeks of values.
 */
function projectTotal(values: number[], days: number): number {
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const weekdays = Array.from({ length: 7 }, (_, w) => {
    const indexes = values.map((_v, i) => i).filter((i) => i % 7 === w);
    return { x: mean(indexes), y: mean(indexes.map((i) => values[i])) };
  });

  let rise = 0;
  let run = 0;
  values.forEach((value, i) => {
    const usual = weekdays[i % 7];
    rise += (i - usual.x) * (value - usual.y);
    run += (i - usual.x) ** 2;
  });
  const slope = rise / run;

  let total = 0;
  for (let i = values.length; i < values.length + days; i++) {
    const usual = weekdays[i % 7];
    total += usual.y + slope * (i - usual.x);
  }
  return Math.max(0, total);
}

export function buildForecast(
  inputs: ForecastInputs,
  trailingDays = 28,
  projectionDays = 7,
): ForecastResult {
  const { menuItems, summaries } = inputs;

  // Build per-item daily quantity/revenue maps
  const itemDays = new Map<string, Map<string, { qty: number; rev: number }>>();
  for (const s of summaries) {
    if (!s.menu_item_id) continue;
    if (!itemDays.has(s.menu_item_id)) itemDays.set(s.menu_item_id, new Map());
    itemDays.get(s.menu_item_id)!.set(s.date, {
      qty: s.total_quantity,
      rev: s.total_revenue_cents,
    });
  }

  // Build date arrays for trailing window. It ends yesterday, because today's
  // sales are still coming in and would pull every item's trend down.
  const today = new Date();
  const trailingDates: string[] = [];
  for (let i = trailingDays; i >= 1; i--) {
    trailingDates.push(utcDateDaysAgo(i, today));
  }
  const last7Dates = trailingDates.slice(-7);

  const items: ForecastItem[] = [];
  const insufficient_history_items: InsufficientItem[] = [];

  for (const mi of menuItems) {
    const dayMap = itemDays.get(mi.id);
    if (!dayMap) {
      insufficient_history_items.push({ menu_item_id: mi.id, name: mi.name, days_of_data: 0 });
      continue;
    }

    const daysWithData = trailingDates.filter((d) => dayMap.has(d)).length;

    if (daysWithData < 14) {
      insufficient_history_items.push({
        menu_item_id: mi.id,
        name: mi.name,
        days_of_data: daysWithData,
      });
      continue;
    }

    // Confidence based on days of history
    const confidence: 'high' | 'medium' | 'low' =
      daysWithData >= 28 ? 'high' : daysWithData >= 21 ? 'medium' : 'low';

    // Trailing window quantities (0 for missing days)
    const trailingQty = trailingDates.map((d) => dayMap.get(d)?.qty ?? 0);
    const trailingRev = trailingDates.map((d) => dayMap.get(d)?.rev ?? 0);

    const projectedQty = projectTotal(trailingQty, projectionDays);
    const soldQty = trailingQty.reduce((a, b) => a + b, 0);
    const soldRev = trailingRev.reduce((a, b) => a + b, 0);
    const projectedRev = soldQty > 0 ? (soldRev / soldQty) * projectedQty : 0;

    // Last 7d actuals
    // Quantities can be fractional (sold by weight), so drop floating-point noise.
    const actual_units_last_7d =
      Math.round(last7Dates.reduce((sum, d) => sum + (dayMap.get(d)?.qty ?? 0), 0) * 100) / 100;
    const actual_revenue_last_7d_cents = last7Dates.reduce(
      (sum, d) => sum + (dayMap.get(d)?.rev ?? 0),
      0,
    );

    // Raw projections for next 7d
    let projected_units_next_7d = Math.round(projectedQty);
    let projected_revenue_next_7d_cents = Math.round(projectedRev);

    // Cap swing at ±50% vs last 7d actual to prevent wild extrapolation
    if (actual_units_last_7d > 0) {
      const cap = actual_units_last_7d * 1.5;
      const floor = Math.round(actual_units_last_7d * 0.5);
      projected_units_next_7d = Math.min(Math.max(projected_units_next_7d, floor), Math.round(cap));
    }
    if (actual_revenue_last_7d_cents > 0) {
      const revCap = actual_revenue_last_7d_cents * 1.5;
      const revFloor = Math.round(actual_revenue_last_7d_cents * 0.5);
      projected_revenue_next_7d_cents = Math.min(
        Math.max(projected_revenue_next_7d_cents, revFloor),
        Math.round(revCap),
      );
    }

    // Percent change vs last 7d
    const percent_change =
      actual_units_last_7d > 0
        ? Math.round(
            ((projected_units_next_7d - actual_units_last_7d) / actual_units_last_7d) * 1000,
          ) / 10
        : 0;

    const trend_direction: 'up' | 'down' | 'flat' =
      percent_change > 3 ? 'up' : percent_change < -3 ? 'down' : 'flat';

    items.push({
      menu_item_id: mi.id,
      name: mi.name,
      category: mi.category ?? '',
      projected_units_next_7d,
      projected_revenue_next_7d_cents,
      actual_units_last_7d,
      actual_revenue_last_7d_cents,
      trend_direction,
      percent_change,
      confidence,
    });
  }

  // Sort by projected revenue descending
  items.sort((a, b) => b.projected_revenue_next_7d_cents - a.projected_revenue_next_7d_cents);

  return { items, insufficient_history_items, trailing_days: trailingDays, projection_days: projectionDays };
}
