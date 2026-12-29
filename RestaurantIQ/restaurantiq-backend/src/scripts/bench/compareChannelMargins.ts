/**
 * Compares analyzeChannelMargins() with totals computed directly in SQL, for
 * each seeded size. Read-only.
 *
 * The service runs unmodified through the local Supabase API. Its HTTP calls are
 * recorded, so the output shows how many rows each query really returned. Exits
 * 1 when any total differs.
 *
 * The local gateway (Kong) rejects long URLs before PostgREST sees them, which
 * hides any row cap behind an HTTP 414. `--direct` sends REST calls straight to
 * the PostgREST server at BENCH_POSTGREST_URL instead, to show what the service
 * returns when the gateway accepts the URL.
 */
import { Client } from 'pg';
import type { ChannelMarginResult } from '../../services/channelMarginService';
import { BENCH_COMMISSION_BPS, BENCH_FLAT_FEE_CENTS, BENCH_SIZES, buildDataset } from './dataset';
import { assertLoopback, resolveBenchTarget } from './target';

interface ChannelTotals {
  orders: number;
  units: number;
  gross_cents: number;
  food_cost_cents: number;
}
type Totals = Record<'in_house' | 'delivery', ChannelTotals>;

interface RecordedCall {
  table: string;
  status: number;
  rows: number;
  urlLength: number;
}

const calls: RecordedCall[] = [];

function recordFetches(gatewayRestUrl: string, directRestUrl: string | null): void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const requested = input instanceof Request ? input.url : String(input);
    const url = directRestUrl ? requested.replace(gatewayRestUrl, directRestUrl) : requested;
    const response = await realFetch(url, init);
    const body: unknown = await response.clone().json().catch(() => null);
    calls.push({
      table: new URL(url).pathname.split('/').pop() ?? '',
      status: response.status,
      rows: Array.isArray(body) ? body.length : 0,
      urlLength: url.length,
    });
    return response;
  };
}

const SQL_TOTALS = `
  WITH scoped AS (
    SELECT id, CASE WHEN source = 'doordash' THEN 'delivery' ELSE 'in_house' END AS channel
      FROM orders
     WHERE restaurant_id = $1
       AND ordered_at >= now() - interval '30 days'
       AND source IN ('square', 'toast', 'manual', 'doordash')
  ), sales AS (
    SELECT s.channel,
           sum(oi.quantity) AS units,
           sum(oi.quantity::bigint * oi.unit_price_cents) AS gross_cents,
           sum(oi.quantity::bigint * mi.cost_cents) AS food_cost_cents
      FROM scoped s
      JOIN order_items oi ON oi.order_id = s.id
      JOIN menu_items mi ON mi.id = oi.menu_item_id AND mi.restaurant_id = $1
     WHERE mi.cost_cents <> 0
     GROUP BY s.channel
  )
  SELECT c.channel, c.orders, s.units, s.gross_cents, s.food_cost_cents
    FROM (SELECT channel, count(*) AS orders FROM scoped GROUP BY channel) c
    LEFT JOIN sales s USING (channel)`;

async function sqlTotals(client: Client, restaurantId: string): Promise<Totals> {
  const zero = (): ChannelTotals => ({ orders: 0, units: 0, gross_cents: 0, food_cost_cents: 0 });
  const totals: Totals = { in_house: zero(), delivery: zero() };
  const { rows } = await client.query(SQL_TOTALS, [restaurantId]);
  for (const row of rows) {
    totals[row.channel as keyof Totals] = {
      orders: Number(row.orders),
      units: Number(row.units),
      gross_cents: Number(row.gross_cents),
      food_cost_cents: Number(row.food_cost_cents),
    };
  }
  return totals;
}

function serviceTotals(result: ChannelMarginResult): Totals {
  const forChannel = (channel: keyof Totals): ChannelTotals => ({
    orders: result.summary[channel].order_count,
    units: result.items.reduce((sum, item) => sum + (item[channel]?.units ?? 0), 0),
    gross_cents: result.summary[channel].gross_cents,
    food_cost_cents: result.items.reduce((sum, item) => sum + (item[channel]?.food_cost_cents ?? 0), 0),
  });
  return { in_house: forChannel('in_house'), delivery: forChannel('delivery') };
}

function describeCalls(): void {
  for (const table of ['menu_items', 'orders', 'order_items']) {
    const forTable = calls.filter((c) => c.table === table);
    if (forTable.length === 0) continue;
    const rows = forTable.reduce((sum, c) => sum + c.rows, 0);
    const longest = forTable.reduce((max, c) => Math.max(max, c.urlLength), 0);
    const perCall = forTable.slice(0, 4).map((c) => c.rows).join(', ');
    const statuses = Array.from(new Set(forTable.map((c) => c.status))).join(', ');
    console.error(
      `  ${table}: ${forTable.length} request(s), ${rows} rows (${perCall}${forTable.length > 4 ? ', ...' : ''}), ` +
        `HTTP ${statuses}, longest URL ${longest} chars`,
    );
  }
}

async function main(): Promise<void> {
  const target = resolveBenchTarget();
  // db.ts reads these when it is imported. Set them first, so a hosted URL in
  // .env cannot win, then import the service.
  process.env.SUPABASE_URL = target.supabaseUrl;
  process.env.SUPABASE_SERVICE_ROLE_KEY = target.serviceRoleKey;
  const direct = process.argv.includes('--direct');
  if (direct) {
    console.error(`REST calls:    ${assertLoopback('BENCH_POSTGREST_URL', process.env.BENCH_POSTGREST_URL)} (gateway bypassed)`);
  }
  recordFetches(
    `${target.supabaseUrl}/rest/v1`,
    direct ? (process.env.BENCH_POSTGREST_URL as string) : null,
  );
  const { analyzeChannelMargins } = await import('../../services/channelMarginService');

  const client = new Client({ connectionString: target.databaseUrl });
  await client.connect();
  let mismatches = 0;
  try {
    for (const size of BENCH_SIZES) {
      const { restaurantId } = buildDataset(size, new Date());
      const expected = await sqlTotals(client, restaurantId);
      if (expected.in_house.orders + expected.delivery.orders !== size) {
        throw new Error(`Expected ${size} seeded orders in the window. Re-run the seed.`);
      }
      console.error(`\n=== ${size} orders ===`);
      calls.length = 0;
      let actual: Totals;
      try {
        actual = serviceTotals(
          await analyzeChannelMargins(restaurantId, BENCH_COMMISSION_BPS, BENCH_FLAT_FEE_CENTS),
        );
      } catch (err) {
        mismatches++;
        const cause = (err as { cause?: { message?: string } }).cause;
        console.error(`  SERVICE FAILED: ${(err as Error).message} (${cause?.message ?? 'no cause'})`);
        describeCalls();
        continue;
      }
      describeCalls();
      const table: Record<string, object> = {};
      for (const channel of ['in_house', 'delivery'] as const) {
        for (const metric of ['orders', 'units', 'gross_cents', 'food_cost_cents'] as const) {
          const sql = expected[channel][metric];
          const service = actual[channel][metric];
          if (sql !== service) mismatches++;
          table[`${channel}.${metric}`] = { sql, service, difference: service - sql };
        }
      }
      console.table(table);
    }
  } finally {
    await client.end();
  }
  console.error(mismatches === 0 ? '\nAll totals match.' : `\n${mismatches} mismatch(es).`);
  if (mismatches > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
