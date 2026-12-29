/**
 * Tests for the ingest_orders SQL function and the constraints behind it
 * (migrations 031 and 032), against a real local Postgres.
 *
 *   TEST_DATABASE_URL=postgresql://... npx jest \
 *     --testMatch '<rootDir>/src/services/ingestion/__tests__/ingestOrders.dbtest.ts'
 *
 * Not part of `npm test`, because CI has no database. It refuses any host that
 * is not this machine. Each run creates its own restaurants and deletes them.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const connect = async (): Promise<Client> => {
  const url = process.env.TEST_DATABASE_URL ?? '';
  if (!/^(127\.0\.0\.1|localhost)$/.test(url ? new URL(url).hostname : '')) {
    throw new Error('Set TEST_DATABASE_URL to a Postgres on this machine.');
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
};

let db: Client;
let other: Client;
const created: string[] = [];

beforeAll(async () => {
  db = await connect();
  other = await connect();
});
afterAll(async () => {
  await db.query('DELETE FROM restaurants WHERE id = ANY($1)', [created]);
  await db.end();
  await other.end();
});

async function createTenant(): Promise<{ restaurantId: string; itemId: string }> {
  const [userId, restaurantId, itemId] = [randomUUID(), randomUUID(), randomUUID()];
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, `${userId}@example.test`]);
  await db.query("INSERT INTO restaurants (id, user_id, name) VALUES ($1, $2, 'ingest test')", [restaurantId, userId]);
  await db.query(
    "INSERT INTO menu_items (id, restaurant_id, name, price_cents) VALUES ($1, $2, 'Item', 1000)",
    [itemId, restaurantId],
  );
  created.push(restaurantId);
  return { restaurantId, itemId };
}

const payload = (externalId: string, itemId: string, quantity = 1) => ({
  external_id: externalId,
  total_cents: 1000,
  ordered_at: '2026-05-20T23:30:00.000Z',
  items: [{ menu_item_id: itemId, quantity, unit_price_cents: 1000 }],
});

const ingest = async (client: Client, restaurantId: string, orders: unknown[]) =>
  (await client.query("SELECT ingest_orders($1, 'square', $2) AS r", [restaurantId, JSON.stringify(orders)])).rows[0].r;

const counts = async (restaurantId: string) =>
  (
    await db.query(
      `SELECT count(DISTINCT o.id)::int AS orders, count(oi.id)::int AS lines
         FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
        WHERE o.restaurant_id = $1`,
      [restaurantId],
    )
  ).rows[0];

it('saves orders with their lines, and a second run changes nothing', async () => {
  const { restaurantId, itemId } = await createTenant();
  const orders = [payload('a', itemId), payload('b', itemId, 0.5)];

  expect(await ingest(db, restaurantId, orders)).toEqual({ inserted: 2, repaired: 0, dates: ['2026-05-20'] });
  expect(await ingest(db, restaurantId, orders)).toEqual({ inserted: 0, repaired: 0, dates: [] });
  expect(await counts(restaurantId)).toEqual({ orders: 2, lines: 2 });
});

it('saves no orders when one line is invalid', async () => {
  const { restaurantId, itemId } = await createTenant();
  const bad = { ...payload('b', itemId), items: [{ menu_item_id: itemId, quantity: null, unit_price_cents: 1 }] };

  await expect(ingest(db, restaurantId, [payload('a', itemId), bad])).rejects.toThrow(/quantity/);
  expect(await counts(restaurantId)).toEqual({ orders: 0, lines: 0 });
});

it('adds lines to an order an earlier failed sync left empty', async () => {
  const { restaurantId, itemId } = await createTenant();
  await db.query(
    `INSERT INTO orders (restaurant_id, source, external_id, total_cents, ordered_at)
     VALUES ($1, 'square', 'a', 1000, '2026-05-20T23:30:00Z')`,
    [restaurantId],
  );

  expect(await ingest(db, restaurantId, [payload('a', itemId)])).toEqual({
    inserted: 0,
    repaired: 1,
    dates: ['2026-05-20'],
  });
  expect(await counts(restaurantId)).toEqual({ orders: 1, lines: 1 });
});

it('saves an order once when the payload repeats it', async () => {
  const { restaurantId, itemId } = await createTenant();
  await ingest(db, restaurantId, [payload('a', itemId), payload('a', itemId)]);
  expect(await counts(restaurantId)).toEqual({ orders: 1, lines: 1 });
});

it('rejects a menu item that belongs to another restaurant', async () => {
  const mine = await createTenant();
  const theirs = await createTenant();
  await expect(ingest(db, mine.restaurantId, [payload('a', theirs.itemId)])).rejects.toThrow(/another restaurant/);
  expect(await counts(mine.restaurantId)).toEqual({ orders: 0, lines: 0 });
});

it('rejects an order with no external id, which could not be deduplicated', async () => {
  const { restaurantId, itemId } = await createTenant();
  await expect(
    ingest(db, restaurantId, [{ ...payload('a', itemId), external_id: null }]),
  ).rejects.toThrow(/external_id/);
});

it.each([['new orders', false], ['empty orders', true]])(
  'two overlapping ingests of the same %s store each line once',
  async (_name, seedEmpty) => {
    const { restaurantId, itemId } = await createTenant();
    const ids = Array.from({ length: 50 }, (_, i) => `o${i}`);
    if (seedEmpty) {
      await db.query(
        `INSERT INTO orders (restaurant_id, source, external_id, total_cents, ordered_at)
         SELECT $1, 'square', e, 1000, '2026-05-20T23:30:00Z' FROM unnest($2::text[]) e`,
        [restaurantId, ids],
      );
    }
    const orders = ids.map((id) => payload(id, itemId));

    // Hold the first ingest open so the second is certain to overlap it.
    await db.query('BEGIN');
    await ingest(db, restaurantId, orders);
    const second = ingest(other, restaurantId, [...orders].reverse());
    await new Promise((r) => setTimeout(r, 300));
    await db.query('COMMIT');

    expect(await second).toEqual({ inserted: 0, repaired: 0, dates: [] });
    expect(await counts(restaurantId)).toEqual({ orders: 50, lines: 50 });
  },
);

it('cannot be called with the public API roles', async () => {
  const { rows } = await db.query(
    `SELECT r AS role, has_function_privilege(r, 'public.ingest_orders(uuid, text, jsonb)', 'EXECUTE') AS allowed
       FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r`,
  );
  expect(rows).toEqual([
    { role: 'anon', allowed: false },
    { role: 'authenticated', allowed: false },
    { role: 'service_role', allowed: true },
  ]);
});
