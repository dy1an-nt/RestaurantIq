/**
 * Tests for the SQL functions in migrations 028 and 037, against a real local Postgres.
 *
 *   npm run test:db     (needs a local Supabase and .env.bench)
 *
 * Every test runs in a transaction that is rolled back, so nothing is left
 * behind and seeded data is not changed. Each one drops the functions and creates
 * them again from the migration files, so those files are what gets tested and not an
 * older copy that happens to be installed.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { Client } from 'pg';
import { buildDataset } from '../../scripts/bench/dataset';
import { resolveBenchTarget } from '../../scripts/bench/target';
import { aggregateChannelSales, aggregateDailyOrderCounts, aggregateHourlySales } from './rawAggregation';

const FROM = '2026-03-01T00:00:00.000Z';
const TO = '2026-03-30T18:00:00.000Z';

const MIGRATIONS = ['028_analytics_functions.sql', '037_daily_order_counts.sql'].map((file) =>
  readFileSync(path.join(__dirname, '..', '..', '..', 'migrations', file), 'utf8').replace(
    /^(BEGIN|COMMIT);$/gm,
    '',
  ),
);

let db: Client;

beforeAll(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db = new Client({ connectionString: resolveBenchTarget().databaseUrl });
  await db.connect();
});
afterAll(() => db.end());
beforeEach(async () => {
  await db.query('BEGIN');
  await db.query('DROP FUNCTION IF EXISTS channel_sales(uuid, timestamptz)');
  await db.query('DROP FUNCTION IF EXISTS hourly_sales(uuid, timestamptz, timestamptz)');
  await db.query('DROP FUNCTION IF EXISTS daily_order_counts(uuid, timestamptz)');
  for (const sql of MIGRATIONS) await db.query(sql);
});
afterEach(() => db.query('ROLLBACK'));

interface TestOrder {
  id: string;
  source: string;
  ordered_at: string;
  total_cents: number;
}
interface TestLine {
  order_id: string;
  menu_item_id: string | null;
  quantity: number;
  unit_price_cents: number;
}

async function createTenant(): Promise<{ restaurantId: string; itemId: string }> {
  const [userId, restaurantId, itemId] = [randomUUID(), randomUUID(), randomUUID()];
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, `${userId}@example.test`]);
  await db.query("INSERT INTO restaurants (id, user_id, name) VALUES ($1, $2, 'T')", [restaurantId, userId]);
  await db.query(
    "INSERT INTO menu_items (id, restaurant_id, name, price_cents, cost_cents) VALUES ($1, $2, 'Item', 1000, 300)",
    [itemId, restaurantId],
  );
  return { restaurantId, itemId };
}

async function insertSales(restaurantId: string, orders: TestOrder[], lines: TestLine[]): Promise<void> {
  await db.query(
    `INSERT INTO orders (id, restaurant_id, source, ordered_at, total_cents)
     SELECT r.id, $1, r.source, r.ordered_at, r.total_cents
       FROM json_populate_recordset(NULL::orders, $2) r`,
    [restaurantId, JSON.stringify(orders)],
  );
  await db.query(
    `INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price_cents)
     SELECT r.order_id, r.menu_item_id, r.quantity, r.unit_price_cents
       FROM json_populate_recordset(NULL::order_items, $1) r`,
    [JSON.stringify(lines)],
  );
}

const order = (source: string, ordered_at: string, total_cents = 1000): TestOrder => ({
  id: randomUUID(),
  source,
  ordered_at,
  total_cents,
});

// Results go through JSON, as they do through PostgREST.
const channelSales = async (restaurantId: string, since = FROM) =>
  (await db.query('SELECT channel_sales($1, $2) AS result', [restaurantId, since])).rows[0].result;
const hourlySales = async (restaurantId: string, from = FROM, to = TO) =>
  (
    await db.query("SELECT coalesce(json_agg(h), '[]') AS result FROM hourly_sales($1, $2, $3) h", [
      restaurantId,
      from,
      to,
    ])
  ).rows[0].result;

const dailyOrderCounts = async (restaurantId: string, from = FROM) =>
  (
    await db.query("SELECT coalesce(json_agg(d), '[]') AS result FROM daily_order_counts($1, $2) d", [
      restaurantId,
      from,
    ])
  ).rows[0].result;

/** Row order inside channel_sales carries no meaning, so compare it sorted. */
const sorted = (sales: { orders: any[]; items: any[] }) => {
  const byKey = (a: object, b: object) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
  const pick = (i: any) => ({ menu_item_id: i.menu_item_id, source: i.source, units: i.units, gross_cents: i.gross_cents });
  const count = (o: any) => ({ source: o.source, order_count: o.order_count });
  return { orders: sales.orders.map(count).sort(byKey), items: sales.items.map(pick).sort(byKey) };
};

describe('matches the Node grouping it replaced', () => {
  it('on 2,000 generated orders, for every function', async () => {
    const { restaurantId } = await createTenant();
    const data = buildDataset(2000, new Date(TO));
    await db.query(
      `INSERT INTO menu_items (id, restaurant_id, name, category, price_cents, cost_cents)
       SELECT r.id, $1, r.name, r.category, r.price_cents, r.cost_cents
         FROM json_populate_recordset(NULL::menu_items, $2) r`,
      [restaurantId, JSON.stringify(data.menuItems)],
    );
    await insertSales(restaurantId, data.orders, data.orderItems);

    expect(sorted(await channelSales(restaurantId))).toEqual(
      sorted(aggregateChannelSales(data.orders, data.orderItems)),
    );
    // Order matters here: the endpoint returns these rows as they come.
    expect(await hourlySales(restaurantId)).toEqual(aggregateHourlySales(data.orders));
    expect(await dailyOrderCounts(restaurantId)).toEqual(
      aggregateDailyOrderCounts(data.orders.filter((o) => new Date(o.ordered_at) >= new Date(FROM))),
    );
  });

  it('counts orders that have no items or only deleted items', async () => {
    const { restaurantId } = await createTenant();
    const orders = [order('square', FROM), order('toast', FROM)];
    const lines = [{ order_id: orders[1].id, menu_item_id: null, quantity: 2, unit_price_cents: 500 }];
    await insertSales(restaurantId, orders, lines);

    const result = await channelSales(restaurantId);
    expect(sorted(result)).toEqual(sorted(aggregateChannelSales(orders, lines)));
    expect(result.items).toEqual([]);
  });

  it('returns empty lists for a restaurant with no orders', async () => {
    const { restaurantId } = await createTenant();
    expect(await channelSales(restaurantId)).toEqual({ orders: [], items: [] });
    expect(await hourlySales(restaurantId)).toEqual([]);
    expect(await dailyOrderCounts(restaurantId)).toEqual([]);
  });
});

describe('boundaries and types', () => {
  it('includes orders exactly on the window edges and excludes those just outside', async () => {
    const { restaurantId } = await createTenant();
    await insertSales(
      restaurantId,
      [
        order('square', '2026-02-28T23:59:59.999Z', 1),
        order('square', FROM, 10),
        order('square', TO, 100),
        order('square', '2026-03-30T18:00:00.001Z', 1000),
      ],
      [],
    );
    const hours = await hourlySales(restaurantId);
    expect(hours.reduce((sum: number, h: any) => sum + h.revenue_cents, 0)).toBe(110);
    // The other two have a lower bound only.
    expect((await channelSales(restaurantId)).orders).toEqual([{ source: 'square', order_count: 3 }]);
    expect(await dailyOrderCounts(restaurantId)).toEqual([
      { day: '2026-03-01', order_count: 1 },
      { day: '2026-03-30', order_count: 2 },
    ]);
  });

  it('buckets by UTC day and hour whatever the session time zone is', async () => {
    const { restaurantId } = await createTenant();
    // Sunday 03:30 UTC is still Saturday evening in Los Angeles.
    await insertSales(restaurantId, [order('square', '2026-03-08T03:30:00.000Z')], []);
    await db.query("SET LOCAL TimeZone = 'America/Los_Angeles'");
    expect(await hourlySales(restaurantId)).toEqual([{ day: 0, hour: 3, revenue_cents: 1000, orders: 1 }]);
    expect(await dailyOrderCounts(restaurantId)).toEqual([{ day: '2026-03-08', order_count: 1 }]);
  });

  it('rounds each line to a whole cent and keeps decimal units', async () => {
    // Items sold by weight need a decimal column. The change is rolled back.
    await db.query('ALTER TABLE order_items ALTER COLUMN quantity TYPE numeric(12,5)');
    const { restaurantId, itemId } = await createTenant();
    const orders = [order('square', FROM)];
    const lines = [
      [0.5, 999], // 499.5 rounds to 500, twice. Rounding the total would give 999.
      [0.5, 999],
      [1.005, 100], // Exactly 100.5, which floating point puts just below the half.
    ].map(([quantity, unit_price_cents]) => ({
      order_id: orders[0].id,
      menu_item_id: itemId,
      quantity,
      unit_price_cents,
    }));
    await insertSales(restaurantId, orders, lines);

    const { items } = await channelSales(restaurantId);
    expect(items).toEqual([{ menu_item_id: itemId, source: 'square', units: 2.005, gross_cents: 1101 }]);
    expect(aggregateChannelSales(orders, lines).items).toEqual(items);
  });

  it('adds up cents past the 32-bit integer limit', async () => {
    const { restaurantId, itemId } = await createTenant();
    const orders = [order('square', FROM, 2_000_000_000), order('square', FROM, 2_000_000_000)];
    await insertSales(restaurantId, orders, [
      { order_id: orders[0].id, menu_item_id: itemId, quantity: 3, unit_price_cents: 1_000_000_000 },
    ]);
    expect((await hourlySales(restaurantId))[0].revenue_cents).toBe(4_000_000_000);
    expect((await channelSales(restaurantId)).items[0].gross_cents).toBe(3_000_000_000);
  });
});

describe('tenant isolation', () => {
  it("never includes another restaurant's orders", async () => {
    const a = await createTenant();
    const b = await createTenant();
    const orderA = order('square', FROM, 1000);
    const orderB = order('doordash', FROM, 9999);
    await insertSales(a.restaurantId, [orderA], [
      { order_id: orderA.id, menu_item_id: a.itemId, quantity: 1, unit_price_cents: 1000 },
    ]);
    // B's order points at A's menu item, so filtering on the item alone would leak it.
    // Migration 038 refuses that line, so its trigger is off for this transaction.
    await db.query('ALTER TABLE order_items DISABLE TRIGGER order_items_check_restaurant_insert');
    await insertSales(b.restaurantId, [orderB], [
      { order_id: orderB.id, menu_item_id: a.itemId, quantity: 7, unit_price_cents: 1000 },
    ]);

    expect(await channelSales(a.restaurantId)).toEqual({
      orders: [{ source: 'square', order_count: 1 }],
      items: [{ menu_item_id: a.itemId, source: 'square', units: 1, gross_cents: 1000 }],
    });
    expect(await hourlySales(a.restaurantId)).toEqual([{ day: 0, hour: 0, revenue_cents: 1000, orders: 1 }]);
    expect(await dailyOrderCounts(a.restaurantId)).toEqual([{ day: '2026-03-01', order_count: 1 }]);
    expect(await channelSales(randomUUID())).toEqual({ orders: [], items: [] });
  });
});

describe('permissions', () => {
  const CALLS = {
    channel_sales: 'SELECT channel_sales(gen_random_uuid(), now())',
    hourly_sales: 'SELECT * FROM hourly_sales(gen_random_uuid(), now(), now())',
    daily_order_counts: 'SELECT * FROM daily_order_counts(gen_random_uuid(), now())',
  };

  it.each(['anon', 'authenticated'])('%s cannot execute any of them', async (role) => {
    for (const call of Object.values(CALLS)) {
      await db.query('SAVEPOINT before_call');
      await db.query(`SET LOCAL ROLE ${role}`);
      await expect(db.query(call)).rejects.toThrow(/permission denied for function/);
      await db.query('ROLLBACK TO SAVEPOINT before_call');
    }
  });

  it('service_role can execute all of them', async () => {
    await db.query('SET LOCAL ROLE service_role');
    for (const call of Object.values(CALLS)) await expect(db.query(call)).resolves.toBeDefined();
  });

  it('grants execute to nobody but the owner and service_role', async () => {
    const { rows } = await db.query(
      `SELECT DISTINCT coalesce(r.rolname, 'PUBLIC') AS grantee
         FROM pg_proc p
         CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         LEFT JOIN pg_roles r ON r.oid = a.grantee
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('channel_sales', 'hourly_sales', 'daily_order_counts')
          AND a.grantee <> p.proowner`,
    );
    expect(rows).toEqual([{ grantee: 'service_role' }]);
  });
});

// Uses the installed functions, because PostgREST cannot see this transaction.
describe('through the Supabase API', () => {
  it('accepts the parameter names the app sends and returns the expected shapes', async () => {
    const target = resolveBenchTarget();
    const api = createClient(target.supabaseUrl, target.serviceRoleKey, { auth: { persistSession: false } });
    const { restaurantId } = buildDataset(1000, new Date());
    const window = { p_restaurant_id: restaurantId, p_from: '2000-01-01T00:00:00Z', p_to: '2100-01-01T00:00:00Z' };

    const hourly = await api.rpc('hourly_sales', window);
    expect(hourly.error).toBeNull();
    expect(hourly.data[0]).toEqual({
      day: expect.any(Number),
      hour: expect.any(Number),
      revenue_cents: expect.any(Number),
      orders: expect.any(Number),
    });
    const channel = await api.rpc('channel_sales', { p_restaurant_id: restaurantId, p_since: window.p_from });
    expect(channel.error).toBeNull();
    expect(channel.data.orders[0]).toEqual({ source: expect.any(String), order_count: expect.any(Number) });
    expect(channel.data.items[0]).toEqual({
      menu_item_id: expect.any(String),
      source: expect.any(String),
      units: expect.any(Number),
      gross_cents: expect.any(Number),
    });
  });
});
