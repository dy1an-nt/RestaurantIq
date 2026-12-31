/**
 * The database refuses to link one restaurant's rows to another's (migration
 * 038), against a real local Postgres that has the migration applied.
 *
 *   npm run test:db     (needs a local Supabase and .env.bench)
 *
 * Every test runs in a transaction that is rolled back.
 */
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { resolveBenchTarget } from '../../scripts/bench/target';

let db: Client;

beforeAll(async () => {
  db = new Client({ connectionString: resolveBenchTarget().databaseUrl });
  await db.connect();
});
afterAll(() => db.end());
beforeEach(() => db.query('BEGIN'));
afterEach(() => db.query('ROLLBACK'));

interface Tenant {
  restaurantId: string;
  itemId: string;
  orderId: string;
  conversationId: string;
  insightId: string;
}

async function createTenant(): Promise<Tenant> {
  const [userId, restaurantId, itemId, orderId, conversationId, insightId] = Array.from({ length: 6 }, () => randomUUID());
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, `${userId}@example.test`]);
  await db.query("INSERT INTO restaurants (id, user_id, name) VALUES ($1, $2, 'T')", [restaurantId, userId]);
  await db.query("INSERT INTO menu_items (id, restaurant_id, name, price_cents) VALUES ($1, $2, 'Item', 1000)", [itemId, restaurantId]);
  await db.query("INSERT INTO orders (id, restaurant_id, source, ordered_at, total_cents) VALUES ($1, $2, 'square', now(), 1000)", [orderId, restaurantId]);
  await db.query('INSERT INTO chat_conversations (id, restaurant_id) VALUES ($1, $2)', [conversationId, restaurantId]);
  await insertInsight(insightId, restaurantId, itemId);
  return { restaurantId, itemId, orderId, conversationId, insightId };
}

const insertInsight = (id: string, restaurantId: string, itemId: string | null) =>
  db.query(
    `INSERT INTO insights (id, restaurant_id, menu_item_id, dedup_key, category, priority, title,
                           explanation, metric, impact, action, link)
     VALUES ($1, $2, $3, gen_random_uuid()::text, 'operational', 'low', 't', 'e', 'm', 'i', 'a', 'menu')`,
    [id, restaurantId, itemId],
  );
const insertSummary = (restaurantId: string, itemId: string | null) =>
  db.query(
    `INSERT INTO daily_summaries (restaurant_id, menu_item_id, date, total_quantity, total_revenue_cents, total_orders)
     VALUES ($1, $2, '2026-03-01', 1, 1000, 1)`,
    [restaurantId, itemId],
  );
const insertAlert = (restaurantId: string, itemId: string | null) =>
  db.query(
    `INSERT INTO alerts (restaurant_id, menu_item_id, type, severity, title, message, dedup_key)
     VALUES ($1, $2, 'no_sales', 'info', 't', 'm', $3)`,
    [restaurantId, itemId, randomUUID()],
  );
const insertEvent = (restaurantId: string, insightId: string) =>
  db.query("INSERT INTO insight_events (restaurant_id, insight_id, event) VALUES ($1, $2, 'dismissed')", [restaurantId, insightId]);
const insertMessage = (restaurantId: string, conversationId: string) =>
  db.query("INSERT INTO chat_messages (restaurant_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'q')", [restaurantId, conversationId]);
const insertLines = (orderId: string, itemIds: Array<string | null>) =>
  db.query(
    `INSERT INTO order_items (order_id, menu_item_id, quantity, unit_price_cents)
     SELECT $1, i, 1, 1000 FROM unnest($2::uuid[]) i`,
    [orderId, itemIds],
  );

const rowsOf = async (table: string, restaurantId: string) =>
  (await db.query(`SELECT * FROM ${table} WHERE restaurant_id = $1`, [restaurantId])).rows;

/** Foreign key violation, for the constraints and the trigger alike. */
const REFUSED = expect.objectContaining({ code: '23503' });

describe("a link to another restaurant's row is refused", () => {
  it.each<[string, (a: Tenant, b: Tenant) => Promise<unknown>]>([
    ['daily summary to menu item', (a, b) => insertSummary(a.restaurantId, b.itemId)],
    ['alert to menu item', (a, b) => insertAlert(a.restaurantId, b.itemId)],
    ['insight to menu item', (a, b) => insertInsight(randomUUID(), a.restaurantId, b.itemId)],
    ['insight event to insight', (a, b) => insertEvent(a.restaurantId, b.insightId)],
    ['chat message to conversation', (a, b) => insertMessage(a.restaurantId, b.conversationId)],
    ['order line to menu item', (a, b) => insertLines(a.orderId, [a.itemId, b.itemId])],
    [
      'order line changed to another menu item',
      async (a, b) => {
        await insertLines(a.orderId, [a.itemId]);
        await db.query('UPDATE order_items SET menu_item_id = $1 WHERE order_id = $2', [b.itemId, a.orderId]);
      },
    ],
    [
      'order moved to another restaurant',
      (a, b) => db.query('UPDATE orders SET restaurant_id = $1 WHERE id = $2', [b.restaurantId, a.orderId]),
    ],
    [
      'menu item moved to another restaurant',
      async (_a, b) => {
        const { restaurantId } = await createTenant();
        await db.query('DELETE FROM insights WHERE menu_item_id = $1', [b.itemId]);
        await db.query('UPDATE menu_items SET restaurant_id = $1 WHERE id = $2', [restaurantId, b.itemId]);
      },
    ],
  ])('%s', async (_name, link) => {
    const [a, b] = [await createTenant(), await createTenant()];
    await expect(link(a, b)).rejects.toEqual(REFUSED);
  });
});

describe('ordinary writes still work', () => {
  const seedLinks = async (t: Tenant) => {
    await insertSummary(t.restaurantId, t.itemId);
    await insertAlert(t.restaurantId, t.itemId);
    await insertEvent(t.restaurantId, t.insightId);
    await insertMessage(t.restaurantId, t.conversationId);
    await insertLines(t.orderId, [t.itemId, null]);
  };

  it('accepts links inside one restaurant, and rows with no menu item', async () => {
    const t = await createTenant();
    await seedLinks(t);
    await insertSummary(t.restaurantId, null);
    await insertAlert(t.restaurantId, null);
    await insertInsight(randomUUID(), t.restaurantId, null);
    // An upsert sends restaurant_id again without changing it.
    await db.query('UPDATE menu_items SET restaurant_id = restaurant_id WHERE id = $1', [t.itemId]);
  });

  it('keeps the history of a deleted menu item in its own restaurant', async () => {
    const t = await createTenant();
    await seedLinks(t);
    await db.query('DELETE FROM menu_items WHERE id = $1', [t.itemId]);

    for (const table of ['daily_summaries', 'insights']) {
      expect(await rowsOf(table, t.restaurantId)).toEqual([expect.objectContaining({ menu_item_id: null })]);
    }
    expect(await rowsOf('alerts', t.restaurantId)).toEqual([]);
    const lines = await db.query('SELECT menu_item_id FROM order_items WHERE order_id = $1', [t.orderId]);
    expect(lines.rows).toEqual([{ menu_item_id: null }, { menu_item_id: null }]);
  });

  it('deleting a restaurant deletes everything linked to it', async () => {
    const t = await createTenant();
    await seedLinks(t);
    await db.query('DELETE FROM restaurants WHERE id = $1', [t.restaurantId]);
    for (const table of ['menu_items', 'orders', 'daily_summaries', 'alerts', 'insights', 'insight_events', 'chat_messages']) {
      expect(await rowsOf(table, t.restaurantId)).toEqual([]);
    }
  });

  // Supabase Auth deletes accounts with a role that cannot read orders, and a
  // statement trigger set off by the cascade runs as that role. This starts the
  // cascade one step later, at menu_items, as a role with the same limit.
  it('a role that cannot read orders can still set off the cascade', async () => {
    const t = await createTenant();
    await seedLinks(t);
    await db.query('CREATE ROLE test_cascade NOLOGIN BYPASSRLS');
    await db.query('GRANT test_cascade TO CURRENT_USER');
    await db.query('GRANT USAGE ON SCHEMA public TO test_cascade');
    await db.query('GRANT SELECT, DELETE ON menu_items TO test_cascade');

    await db.query('SET LOCAL ROLE test_cascade');
    await db.query('DELETE FROM menu_items WHERE id = $1', [t.itemId]);
    await db.query('RESET ROLE');
    expect(await rowsOf('menu_items', t.restaurantId)).toEqual([]);
  });
});

// PostgREST cannot see this transaction, so this reads the seeded data. Two
// foreign keys between the same tables would make the embed ambiguous and fail.
it('the API can still embed the menu item in a summary, alert or insight', async () => {
  const target = resolveBenchTarget();
  const api = createClient(target.supabaseUrl, target.serviceRoleKey, { auth: { persistSession: false } });
  for (const table of ['daily_summaries', 'alerts', 'insights']) {
    const { data, error } = await api
      .from(table)
      .select('id, menu_items(name)')
      .not('menu_item_id', 'is', null)
      .limit(1);
    expect(error).toBeNull();
    if (table === 'daily_summaries') expect(data).toEqual([{ id: expect.any(String), menu_items: { name: expect.any(String) } }]);
  }
});
