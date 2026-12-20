/**
 * DoorDash ingestion entry point — the second order source, structurally a
 * mirror of services/square/ingestSquare.ts.
 *
 * Pulls catalog → upserts menu_items, pulls orders → upserts orders +
 * order_items, then rebuilds daily_summaries and regenerates alerts. All writes
 * go through the SHARED persistence layer (services/ingestion/persistence), so
 * DoorDash data dedupes, links, and aggregates exactly like Square — and flows
 * into the same daily_summaries that margins, insights, and alerts read from.
 *
 * Every record is tagged source='doordash'; logs are prefixed [doordash].
 */
import { supabase } from '../../db';
import {
  getDoorDashClient,
  isMockMode,
  refreshAccessToken,
  DOORDASH_SOURCE,
} from './doordashClient';
import { normalizeCatalogItem, normalizeOrder } from './normalizers';
import { IngestResult, MenuItemRow, NormalizedOrder } from '../ingestion/types';
import {
  upsertCatalog,
  upsertOrders,
  refreshDailySummaries,
  runAlerts,
} from '../ingestion/persistence';
import { ensureFreshToken, TokenProvider } from '../ingestion/ensureFreshToken';

type DoorDashCreds = {
  id: string;
  doordash_store_id: string | null;
  doordash_access_token: string | null;
  doordash_refresh_token: string | null;
  doordash_token_expires_at: string | null;
};

const loadRestaurantCreds = async (restaurantId: string): Promise<DoorDashCreds> => {
  const { data, error } = await supabase
    .from('restaurants')
    .select(
      'id, doordash_store_id, doordash_access_token, doordash_refresh_token, doordash_token_expires_at',
    )
    .eq('id', restaurantId)
    .single();

  if (error) throw new Error(`Restaurant lookup failed: ${error.message}`);
  if (!data) throw new Error('Restaurant not found');
  return data as DoorDashCreds;
};

/** DoorDash's columns on the restaurants row and its OAuth refresh call. */
export const DOORDASH_TOKENS: TokenProvider = {
  name: 'doordash',
  label: 'DoorDash',
  columns: {
    accessToken: 'doordash_access_token',
    refreshToken: 'doordash_refresh_token',
    expiresAt: 'doordash_token_expires_at',
    connected: 'delivery_connected',
  },
  refresh: refreshAccessToken,
};

export const ingestDoorDash = async (restaurantId: string): Promise<IngestResult> => {
  const restaurant = await loadRestaurantCreds(restaurantId);

  // Live mode requires a connected store; mock mode generates its own data.
  if (!isMockMode() && !restaurant.doordash_store_id) {
    throw new Error('Restaurant has no doordash_store_id — call /connect first.');
  }

  const accessToken = isMockMode() ? null : await ensureFreshToken(restaurant, DOORDASH_TOKENS);
  const client = getDoorDashClient({
    accessToken,
    storeId: restaurant.doordash_store_id,
  });

  // 1. Catalog
  const rawCatalog = await client.fetchCatalog();
  const catalogRows: MenuItemRow[] = [];
  for (const item of rawCatalog) {
    const row = normalizeCatalogItem(item, restaurantId);
    if (row) catalogRows.push(row);
  }
  const externalToInternal = await upsertCatalog(catalogRows, DOORDASH_SOURCE);

  // 2. Orders
  const rawOrders = await client.fetchOrders();
  const orderRows: NormalizedOrder[] = [];
  for (const o of rawOrders) {
    const norm = normalizeOrder(o, restaurantId);
    if (norm) orderRows.push(norm);
  }
  const { count: orderCount, insertedDates } = await upsertOrders(
    orderRows,
    externalToInternal,
    DOORDASH_SOURCE,
  );

  // 3. Recompute daily_summaries (source-agnostic — now includes DoorDash).
  await refreshDailySummaries(restaurantId, { insertedOrderDates: insertedDates });

  // 4. Regenerate alerts from the freshly rebuilt summaries (fire-and-forget).
  await runAlerts(restaurantId, DOORDASH_SOURCE);

  console.error(
    `[doordash] sync complete: ${catalogRows.length} catalog item(s), ${orderCount} new order(s)`,
  );

  return {
    ok: true,
    mock: isMockMode(),
    catalogCount: catalogRows.length,
    orderCount,
  };
};
