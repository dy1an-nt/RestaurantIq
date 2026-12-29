/**
 * Seeds one benchmark restaurant per size (1k, 10k and 50k orders) into the
 * local database. Re-running replaces only those restaurants, whose ids are
 * fixed. `--anchor=<ISO time>` reproduces an earlier run exactly.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import {
  BENCH_COMMISSION_BPS,
  BENCH_FLAT_FEE_CENTS,
  BENCH_SIZES,
  BenchDataset,
  buildDataset,
} from './dataset';
import { assertConfirmed, BenchTarget, resolveBenchTarget } from './target';

const INSERT_BATCH = 5_000;

/** Bulk insert through unnest(), one array parameter per column. */
async function insertRows(
  client: Client,
  table: string,
  columns: Record<string, string>,
  rows: object[],
): Promise<void> {
  const names = Object.keys(columns);
  const arrays = names.map((name, i) => `$${i + 1}::${columns[name]}[]`).join(', ');
  for (let from = 0; from < rows.length; from += INSERT_BATCH) {
    const batch = rows.slice(from, from + INSERT_BATCH) as Record<string, unknown>[];
    await client.query(
      `INSERT INTO ${table} (${names.join(', ')}) SELECT * FROM unnest(${arrays})`,
      names.map((name) => batch.map((row) => row[name])),
    );
  }
}

/** restaurants.user_id references auth.users, so each tenant needs a real user. */
async function ensureUser(target: BenchTarget, client: Client, data: BenchDataset): Promise<void> {
  const { rowCount } = await client.query('SELECT 1 FROM auth.users WHERE id = $1', [data.userId]);
  if (rowCount) return;
  const supabase = createClient(target.supabaseUrl, target.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await supabase.auth.admin.createUser({
    id: data.userId,
    email: `bench-${data.size}@example.test`,
    password: randomUUID(),
    email_confirm: true,
  });
  if (error) throw new Error(`auth user create failed: ${error.message}`);
}

async function seedTenant(client: Client, data: BenchDataset): Promise<void> {
  const scoped = <T extends object>(rows: T[]) =>
    rows.map((row) => ({ ...row, restaurant_id: data.restaurantId }));

  await client.query('BEGIN');
  try {
    // order_items cascade from orders. Everything here is keyed by a bench id.
    for (const table of ['daily_summaries', 'orders', 'menu_items']) {
      await client.query(`DELETE FROM ${table} WHERE restaurant_id = $1`, [data.restaurantId]);
    }
    await client.query('DELETE FROM restaurants WHERE id = $1', [data.restaurantId]);

    await client.query(
      `INSERT INTO restaurants
         (id, user_id, name, location, doordash_commission_bps, doordash_flat_fee_cents)
       VALUES ($1, $2, $3, 'Local benchmark', $4, $5)`,
      [data.restaurantId, data.userId, `Bench ${data.size}`, BENCH_COMMISSION_BPS, BENCH_FLAT_FEE_CENTS],
    );
    await insertRows(
      client,
      'menu_items',
      { id: 'uuid', restaurant_id: 'uuid', name: 'text', category: 'text', price_cents: 'int', cost_cents: 'int' },
      scoped(data.menuItems),
    );
    await insertRows(
      client,
      'orders',
      { id: 'uuid', restaurant_id: 'uuid', external_id: 'text', source: 'text', ordered_at: 'timestamptz', total_cents: 'int' },
      scoped(data.orders),
    );
    await insertRows(
      client,
      'order_items',
      { id: 'uuid', order_id: 'uuid', menu_item_id: 'uuid', quantity: 'int', unit_price_cents: 'int' },
      data.orderItems,
    );
    // Same grouping as recomputeRange() in services/ingestion/persistence.ts.
    await client.query(
      `INSERT INTO daily_summaries
         (restaurant_id, menu_item_id, date, total_quantity, total_revenue_cents, total_orders)
       SELECT o.restaurant_id, oi.menu_item_id, (o.ordered_at AT TIME ZONE 'UTC')::date,
              sum(oi.quantity), sum(oi.quantity * oi.unit_price_cents), count(DISTINCT o.id)
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
        WHERE o.restaurant_id = $1 AND oi.menu_item_id IS NOT NULL
        GROUP BY 1, 2, 3`,
      [data.restaurantId],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const target = resolveBenchTarget();
  assertConfirmed(argv, target.databaseHost);

  const anchorArg = argv.find((a) => a.startsWith('--anchor='))?.slice('--anchor='.length);
  const anchor = anchorArg ? new Date(anchorArg) : new Date();
  if (Number.isNaN(anchor.getTime())) throw new Error('--anchor must be an ISO timestamp');
  console.error(`Anchor: ${anchor.toISOString()}`);

  const client = new Client({ connectionString: target.databaseUrl });
  await client.connect();
  try {
    for (const size of BENCH_SIZES) {
      const data = buildDataset(size, anchor);
      await ensureUser(target, client, data);
      await seedTenant(client, data);
      console.error(
        `Seeded ${size} orders, ${data.orderItems.length} order items, restaurant ${data.restaurantId}`,
      );
    }
    await client.query('ANALYZE restaurants, menu_items, orders, order_items, daily_summaries');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
