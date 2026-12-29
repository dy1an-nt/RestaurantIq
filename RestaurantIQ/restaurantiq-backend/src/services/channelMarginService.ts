import { supabase } from '../db';
import { ApiError } from '../middleware/errorHandler';
import { utcDaysAgo } from '../lib/dates';
import { lineCents } from '../lib/lineCents';
import { selectAllPaged } from '../lib/selectAllPaged';
import type { ChannelSales } from './analyticsFunctions';

// ---------------------------------------------------------------------------
// Channel Margin Service
//
// Owns all cross-channel margin math for GET /api/analytics/channel-margins.
// Given a restaurant's DoorDash commission settings, it splits the last-30-day
// order history by channel (in-house vs delivery), computes per-item gross
// revenue, food cost, and — for delivery — the platform "delivery tax" that
// the commission and flat fee consume before the operator sees the money.
//
// Routes stay thin: auth, restaurant lookup (including commission columns),
// call analyzeChannelMargins(), return the result. All monetary values are
// integer cents; no float arithmetic crosses a boundary.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Row types (internal to this service — not exported)
// ---------------------------------------------------------------------------

interface MenuItemRow {
  id: string;
  name: string;
  price_cents: number;
  cost_cents: number | null;
}

// ---------------------------------------------------------------------------
// Public result types
// ---------------------------------------------------------------------------

/**
 * Per-channel sales breakdown for a single menu item.
 * Either channel may be null when the item had no sales on that channel in
 * the 30-day window.
 */
export interface ChannelItemDetail {
  units: number;
  gross_cents: number;
  food_cost_cents: number;
  net_cents: number;
  margin_percent: number;
}

export interface DeliveryItemDetail extends ChannelItemDetail {
  /** Delivery-tax burden allocated to this item (commission + flat fee share). */
  delivery_tax_cents: number;
}

export interface ChannelMarginItem {
  id: string;
  name: string;
  price_cents: number;
  /** null when the item had no in-house sales in the window. */
  in_house: ChannelItemDetail | null;
  /** null when the item had no delivery sales in the window. */
  delivery: DeliveryItemDetail | null;
  /**
   * Absolute margin gap: in_house.margin_percent − delivery.margin_percent.
   * null when sales on only one channel exist (no meaningful comparison).
   */
  margin_gap_percent: number | null;
}

/** Items whose cost_cents is 0 or null — excluded from margin math. */
export interface MissingCostItem {
  id: string;
  name: string;
  price_cents: number;
}

export interface ChannelSummary {
  /** Total gross revenue across all cost-known items. */
  gross_cents: number;
  /** Total net revenue (gross minus food cost, minus delivery tax for delivery). */
  net_cents: number;
  /** Delivery-tax paid (0 for in-house channel). */
  delivery_tax_cents: number;
  /** Number of orders on this channel in the 30-day window. */
  order_count: number;
}

export interface ChannelMarginSummary {
  in_house: ChannelSummary;
  delivery: ChannelSummary;
  /**
   * The item with the largest absolute margin gap between channels, i.e. the
   * item whose delivery margin is furthest below its in-house margin. null
   * when no item has sales on both channels.
   */
  biggest_margin_gap_item: { id: string; name: string; margin_gap_percent: number } | null;
}

export interface DeliveryEconomicsSettings {
  /** Commission rate used for this computation, in basis points (e.g. 2000 = 20%). */
  doordash_commission_bps: number;
  /** Per-order flat fee used for this computation, in integer cents. */
  doordash_flat_fee_cents: number;
}

export interface ChannelMarginResult {
  summary: ChannelMarginSummary;
  items: ChannelMarginItem[];
  settings: DeliveryEconomicsSettings;
  missingCostItems: MissingCostItem[];
}

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------

// Channels that represent in-house (POS) orders.
const IN_HOUSE_SOURCES = new Set(['square', 'toast', 'manual']);
const DELIVERY_SOURCE = 'doordash';

// ---------------------------------------------------------------------------
// Data access
// ---------------------------------------------------------------------------

/**
 * Reads the restaurant's menu and its last-30-day sales, then delegates all
 * margin math to buildChannelMarginAnalysis.
 *
 * The channel_sales SQL function (migration 028) does the grouping, so the size
 * of the response depends on the menu and not on the number of orders. It takes
 * the restaurant id and filters orders by it, and reaches order_items only
 * through those orders.
 *
 * @throws {ApiError} (500) when any upstream Supabase query fails.
 */
export async function analyzeChannelMargins(
  restaurantId: string,
  commissionBps: number,
  flatFeeCents: number,
): Promise<ChannelMarginResult> {
  let menuItems: MenuItemRow[];
  try {
    menuItems = await selectAllPaged<MenuItemRow>((from, to) =>
      supabase
        .from('menu_items')
        .select('id, name, price_cents, cost_cents')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    );
  } catch (cause) {
    throw new ApiError(500, 'Failed to fetch menu items', { cause });
  }

  const { data: sales, error } = await supabase.rpc('channel_sales', {
    p_restaurant_id: restaurantId,
    p_since: utcDaysAgo(30).toISOString(),
  });
  if (error) throw new ApiError(500, 'Failed to fetch channel sales', { cause: error });

  return buildChannelMarginAnalysis(menuItems, sales as ChannelSales, commissionBps, flatFeeCents);
}

// ---------------------------------------------------------------------------
// Pure transform (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Pure transform: given menu items, sales grouped by item and order source, and
 * commission settings, produces the full cross-channel margin analysis. Kept separate
 * from data access so the math is trivial to unit-test without a DB.
 *
 * Cost rule
 * ---------
 * DoorDash-ingested catalog items have cost_cents = 0 (no cost data from the
 * delivery platform). Treating a $0 cost as real would make every such item
 * appear to have 100% margin — a misleading signal. Items with cost_cents
 * equal to 0 OR null are treated as cost-unknown: excluded from margin items
 * and returned in missingCostItems. Only items with cost_cents > 0 are
 * included in per-channel breakdowns.
 *
 * Flat-fee allocation
 * -------------------
 * The total flat-fee burden is:  doordash_flat_fee_cents × delivery_order_count
 * This is allocated to cost-known delivery items proportionally by their share
 * of total delivery gross revenue. Allocation uses integer floor() division;
 * the remainder (at most N−1 cents for N items) is intentionally dropped
 * rather than assigned to an arbitrary item, keeping the math deterministic
 * and reproducible. The summary's delivery_tax_cents reflects actual allocated
 * tax (commission + allocated flat fees), not the theoretical total.
 *
 * Margin percent
 * --------------
 * Rounded to 2 decimal places. Negative values are valid (item sold below cost).
 */
export function buildChannelMarginAnalysis(
  menuItems: MenuItemRow[],
  sales: ChannelSales,
  commissionBps: number,
  flatFeeCents: number,
): ChannelMarginResult {
  // ── Count orders by channel ──────────────────────────────────────────────
  // Unknown sources are silently ignored: they appear in neither channel.
  let deliveryOrderCount = 0;
  let inHouseOrderCount = 0;
  for (const { source, order_count } of sales.orders) {
    if (source === DELIVERY_SOURCE) deliveryOrderCount += order_count;
    else if (IN_HOUSE_SOURCES.has(source)) inHouseOrderCount += order_count;
  }

  // ── Separate cost-known from unknown items ───────────────────────────────
  // cost_cents === 0 or null → cost-unknown → excluded from margin math.
  const missingCostItems: MissingCostItem[] = [];
  const knownCostItems: MenuItemRow[] = [];

  for (const item of menuItems) {
    if (item.cost_cents == null || item.cost_cents === 0) {
      missingCostItems.push({ id: item.id, name: item.name, price_cents: item.price_cents });
    } else {
      knownCostItems.push(item);
    }
  }

  // ── Combine sales by (menu_item_id, channel) ─────────────────────────────
  //    Several sources can map to one channel. Food cost is units × cost_cents
  //    from the menu_items row.
  const menuItemMap = new Map<string, MenuItemRow>();
  for (const item of knownCostItems) menuItemMap.set(item.id, item);

  interface ChannelAgg {
    units: number;
    gross_cents: number;
    food_cost_cents: number;
  }

  const inHouseAgg = new Map<string, ChannelAgg>();
  const deliveryAgg = new Map<string, ChannelAgg>();

  for (const { menu_item_id, source, units, gross_cents } of sales.items) {
    // Not in the map: the cost is unknown, or the item belongs to another
    // restaurant (should never happen).
    const menuItem = menuItemMap.get(menu_item_id);
    if (!menuItem) continue;

    const isDelivery = source === DELIVERY_SOURCE;
    if (!isDelivery && !IN_HOUSE_SOURCES.has(source)) continue;

    const agg = isDelivery ? deliveryAgg : inHouseAgg;
    const cur = agg.get(menu_item_id) ?? { units: 0, gross_cents: 0, food_cost_cents: 0 };
    cur.units += units;
    cur.gross_cents += gross_cents;
    // cost_cents is guaranteed > 0 here (checked above)
    // Units can be decimal, so the cost is rounded once, on the combined units.
    cur.food_cost_cents = lineCents(cur.units, menuItem.cost_cents as number);
    agg.set(menu_item_id, cur);
  }

  // ── Flat-fee proportional allocation ────────────────────────────────────
  //    Total flat-fee burden = flatFeeCents × deliveryOrderCount.
  //    Allocate to each delivery item proportional to its gross share.
  //    Use floor() — remainder is dropped (documented above).
  const totalFlatFeeBurden = flatFeeCents * deliveryOrderCount;
  const totalDeliveryGross = Array.from(deliveryAgg.values()).reduce(
    (sum, a) => sum + a.gross_cents,
    0,
  );

  /**
   * Returns the flat-fee cents allocated to a single item given its delivery
   * gross revenue. Returns 0 when totalDeliveryGross is 0 (no delivery sales).
   */
  function allocateFlatFee(itemDeliveryGross: number): number {
    if (totalDeliveryGross === 0) return 0;
    return Math.floor((totalFlatFeeBurden * itemDeliveryGross) / totalDeliveryGross);
  }

  // ── Build per-item result rows ───────────────────────────────────────────
  const items: ChannelMarginItem[] = [];

  for (const item of knownCostItems) {
    const ihAgg = inHouseAgg.get(item.id) ?? null;
    const dlAgg = deliveryAgg.get(item.id) ?? null;

    // Item had no sales on either channel in the window — omit entirely.
    if (!ihAgg && !dlAgg) continue;

    let inHouseDetail: ChannelItemDetail | null = null;
    if (ihAgg) {
      const net_cents = ihAgg.gross_cents - ihAgg.food_cost_cents;
      const margin_percent =
        ihAgg.gross_cents > 0
          ? Math.round((net_cents / ihAgg.gross_cents) * 10000) / 100
          : 0;
      inHouseDetail = {
        units: ihAgg.units,
        gross_cents: ihAgg.gross_cents,
        food_cost_cents: ihAgg.food_cost_cents,
        net_cents,
        margin_percent,
      };
    }

    let deliveryDetail: DeliveryItemDetail | null = null;
    if (dlAgg) {
      const commissionCents = Math.floor((dlAgg.gross_cents * commissionBps) / 10000);
      const allocatedFlatFee = allocateFlatFee(dlAgg.gross_cents);
      const delivery_tax_cents = commissionCents + allocatedFlatFee;
      const net_cents = dlAgg.gross_cents - dlAgg.food_cost_cents - delivery_tax_cents;
      const margin_percent =
        dlAgg.gross_cents > 0
          ? Math.round((net_cents / dlAgg.gross_cents) * 10000) / 100
          : 0;
      deliveryDetail = {
        units: dlAgg.units,
        gross_cents: dlAgg.gross_cents,
        food_cost_cents: dlAgg.food_cost_cents,
        net_cents,
        margin_percent,
        delivery_tax_cents,
      };
    }

    const margin_gap_percent =
      inHouseDetail !== null && deliveryDetail !== null
        ? Math.round((inHouseDetail.margin_percent - deliveryDetail.margin_percent) * 100) / 100
        : null;

    items.push({
      id: item.id,
      name: item.name,
      price_cents: item.price_cents,
      in_house: inHouseDetail,
      delivery: deliveryDetail,
      margin_gap_percent,
    });
  }

  // ── Biggest margin-gap item ──────────────────────────────────────────────
  //    Among items with sales on both channels, find the one whose in-house
  //    margin most exceeds its delivery margin (largest positive gap).
  let biggest_margin_gap_item: ChannelMarginSummary['biggest_margin_gap_item'] = null;
  for (const item of items) {
    if (item.margin_gap_percent === null) continue;
    if (
      biggest_margin_gap_item === null ||
      item.margin_gap_percent > biggest_margin_gap_item.margin_gap_percent
    ) {
      biggest_margin_gap_item = {
        id: item.id,
        name: item.name,
        margin_gap_percent: item.margin_gap_percent,
      };
    }
  }

  // ── Channel-level summary totals ─────────────────────────────────────────
  const inHouseSummary: ChannelSummary = { gross_cents: 0, net_cents: 0, delivery_tax_cents: 0, order_count: inHouseOrderCount };
  const deliverySummary: ChannelSummary = { gross_cents: 0, net_cents: 0, delivery_tax_cents: 0, order_count: deliveryOrderCount };

  for (const item of items) {
    if (item.in_house) {
      inHouseSummary.gross_cents += item.in_house.gross_cents;
      inHouseSummary.net_cents += item.in_house.net_cents;
    }
    if (item.delivery) {
      deliverySummary.gross_cents += item.delivery.gross_cents;
      deliverySummary.net_cents += item.delivery.net_cents;
      deliverySummary.delivery_tax_cents += item.delivery.delivery_tax_cents;
    }
  }

  return {
    summary: {
      in_house: inHouseSummary,
      delivery: deliverySummary,
      biggest_margin_gap_item,
    },
    items,
    settings: {
      doordash_commission_bps: commissionBps,
      doordash_flat_fee_cents: flatFeeCents,
    },
    missingCostItems,
  };
}
