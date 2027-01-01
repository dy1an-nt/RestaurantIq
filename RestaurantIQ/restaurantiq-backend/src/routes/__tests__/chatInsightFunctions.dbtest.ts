/**
 * Tests for the SQL functions in migrations 035 and 040, against a real local
 * Postgres that has them applied.
 *
 *   npm run test:db     (needs a local Supabase and .env.bench)
 *
 * Every test runs in a transaction that is rolled back.
 */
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
  conversationId: string;
  insightId: string;
}

async function createTenant(): Promise<Tenant> {
  const [userId, restaurantId, conversationId, insightId] = [1, 2, 3, 4].map(() => randomUUID());
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, `${userId}@example.test`]);
  await db.query("INSERT INTO restaurants (id, user_id, name) VALUES ($1, $2, 'T')", [restaurantId, userId]);
  await db.query(
    "INSERT INTO chat_conversations (id, restaurant_id, updated_at) VALUES ($1, $2, '2026-01-01')",
    [conversationId, restaurantId],
  );
  await db.query(
    `INSERT INTO insights (id, restaurant_id, dedup_key, category, priority, title,
                           explanation, metric, impact, action, link)
     VALUES ($1, $2, 'k', 'operational', 'low', 't', 'e', 'm', 'i', 'a', 'menu')`,
    [insightId, restaurantId],
  );
  return { restaurantId, conversationId, insightId };
}

const value = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0]?.r;

const list = (restaurantId: string) => value('SELECT list_chat_conversations($1) AS r', [restaurantId]);

const saveExchange = (restaurantId: string, conversationId: string, reply: string | null = 'answer') =>
  value("SELECT save_chat_exchange($1, $2, 'question', $3, '{\"daysWithData\": 3}', 10, 5) AS r", [
    restaurantId,
    conversationId,
    reply,
  ]);

const setStatus = (restaurantId: string, insightId: string, status: string) =>
  value('SELECT set_insight_status($1, $2, $3) AS r', [restaurantId, insightId, status]);

const messageCount = (conversationId: string) =>
  value('SELECT count(*)::int AS r FROM chat_messages WHERE conversation_id = $1', [conversationId]);

const insightState = (insightId: string) =>
  value(
    `SELECT json_build_object(
       'status', status,
       'resolved', resolved_at IS NOT NULL,
       'events', (SELECT coalesce(json_agg(event), '[]') FROM insight_events WHERE insight_id = i.id)
     ) AS r FROM insights i WHERE id = $1`,
    [insightId],
  );

const updatedAt = (conversationId: string) =>
  value('SELECT updated_at::text AS r FROM chat_conversations WHERE id = $1', [conversationId]);

/** Runs a statement that must fail, and keeps the transaction usable. */
async function failure(run: () => Promise<unknown>): Promise<string> {
  await db.query('SAVEPOINT attempt');
  try {
    await run();
  } catch (err) {
    await db.query('ROLLBACK TO SAVEPOINT attempt');
    return (err as Error).message;
  }
  throw new Error('Expected the statement to fail');
}

it('counts more than 1,000 messages and lists the newest update first', async () => {
  const a = await createTenant();
  const b = await createTenant();
  await db.query(
    `INSERT INTO chat_conversations (restaurant_id, title, updated_at)
     SELECT $1, 'c' || n, timestamptz '2026-02-01' + n * interval '1 minute'
       FROM generate_series(1, 59) n`,
    [a.restaurantId],
  );
  await db.query(
    `INSERT INTO chat_messages (conversation_id, restaurant_id, role, content)
     SELECT c.id, c.restaurant_id, 'user', 'x'
       FROM chat_conversations c CROSS JOIN generate_series(1, 25)
      WHERE c.restaurant_id = ANY ($1)`,
    [[a.restaurantId, b.restaurantId]],
  );

  const conversations = await list(a.restaurantId);

  expect(conversations).toHaveLength(60);
  expect(conversations.filter((c: any) => c.message_count !== 25)).toEqual([]);
  expect(conversations[0].title).toBe('c59');
  expect(conversations[59].id).toBe(a.conversationId);
  expect(Object.keys(conversations[0]).sort()).toEqual(
    ['created_at', 'id', 'message_count', 'title', 'updated_at'],
  );
  expect(await list(randomUUID())).toEqual([]);
});

it('saves the question before the reply and moves the conversation up', async () => {
  const a = await createTenant();

  const reply = await saveExchange(a.restaurantId, a.conversationId);
  await saveExchange(a.restaurantId, a.conversationId);

  expect(Object.keys(reply).sort()).toEqual(['content', 'context_meta', 'created_at', 'id', 'role']);
  expect(reply).toMatchObject({ role: 'assistant', content: 'answer', context_meta: { daysWithData: 3 } });
  const { rows } = await db.query(
    'SELECT role, created_at::text AS t FROM chat_messages WHERE conversation_id = $1 ORDER BY created_at',
    [a.conversationId],
  );
  expect(rows.map((r) => r.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  expect(new Set(rows.map((r) => r.t)).size).toBe(4);
  expect(await updatedAt(a.conversationId)).toBe(rows[3].t);
});

describe('conversation title', () => {
  const ask = (t: Tenant, question: string) =>
    value("SELECT save_chat_exchange($1, $2, $3, 'answer', '{}', 10, 5) AS r", [
      t.restaurantId,
      t.conversationId,
      question,
    ]);
  const title = async (t: Tenant) => (await list(t.restaurantId))[0].title;

  it('is the first question, and later questions do not change it', async () => {
    const a = await createTenant();
    expect(await title(a)).toBe('New conversation');
    await ask(a, '  How were\n\nsales  today? ');
    expect(await title(a)).toBe('How were sales today?');
    await ask(a, 'And yesterday?');
    expect(await title(a)).toBe('How were sales today?');
  });

  it('keeps a name the owner chose', async () => {
    const a = await createTenant();
    await db.query("UPDATE chat_conversations SET title = 'Payroll' WHERE id = $1", [a.conversationId]);
    await ask(a, 'How were sales?');
    expect(await title(a)).toBe('Payroll');
  });

  it('shortens a long question to 80 characters', async () => {
    const [a, b] = [await createTenant(), await createTenant()];
    await ask(a, 'x'.repeat(80));
    expect(await title(a)).toBe('x'.repeat(80));
    await ask(b, 'x'.repeat(2000));
    expect(await title(b)).toBe(`${'x'.repeat(79)}…`);
  });
});

it('saves neither message when the reply cannot be saved', async () => {
  const a = await createTenant();
  const before = await updatedAt(a.conversationId);

  expect(await failure(() => saveExchange(a.restaurantId, a.conversationId, null))).toMatch(/null value/);

  expect(await messageCount(a.conversationId)).toBe(0);
  expect(await updatedAt(a.conversationId)).toBe(before);
});

it("writes nothing to another restaurant's conversation", async () => {
  const a = await createTenant();
  const b = await createTenant();
  const before = await updatedAt(b.conversationId);

  expect(await saveExchange(a.restaurantId, b.conversationId)).toBeNull();
  expect(await saveExchange(a.restaurantId, randomUUID())).toBeNull();

  expect(await messageCount(b.conversationId)).toBe(0);
  expect(await updatedAt(b.conversationId)).toBe(before);
});

it('changes the status, sets resolved_at and records one event each time', async () => {
  const a = await createTenant();

  const done = await setStatus(a.restaurantId, a.insightId, 'completed');
  expect(Object.keys(done).sort()).toEqual(['id', 'priority', 'resolved_at', 'status', 'title']);
  expect(done.resolved_at).not.toBeNull();

  const reopened = await setStatus(a.restaurantId, a.insightId, 'active');
  expect(reopened).toMatchObject({ status: 'active', resolved_at: null });

  const state = await insightState(a.insightId);
  expect(state.events.sort()).toEqual(['completed', 'reactivated']);
});

it('leaves the insight unchanged when the event cannot be saved', async () => {
  const a = await createTenant();
  await db.query('ALTER TABLE insight_events ADD CONSTRAINT refuse_all CHECK (false) NOT VALID');

  expect(await failure(() => setStatus(a.restaurantId, a.insightId, 'dismissed'))).toMatch(/refuse_all/);

  expect(await insightState(a.insightId)).toEqual({ status: 'active', resolved: false, events: [] });
});

it("changes nothing for another restaurant's insight or a missing one", async () => {
  const a = await createTenant();
  const b = await createTenant();

  expect(await setStatus(a.restaurantId, b.insightId, 'dismissed')).toBeNull();
  expect(await setStatus(a.restaurantId, randomUUID(), 'dismissed')).toBeNull();

  expect(await insightState(b.insightId)).toEqual({ status: 'active', resolved: false, events: [] });
});

it('can be run by service_role and not by anon or authenticated', async () => {
  const a = await createTenant();
  const calls = [
    () => list(a.restaurantId),
    () => saveExchange(a.restaurantId, a.conversationId),
    () => setStatus(a.restaurantId, a.insightId, 'completed'),
  ];

  for (const role of ['anon', 'authenticated']) {
    await db.query(`SET LOCAL ROLE ${role}`);
    for (const call of calls) {
      expect(await failure(call)).toMatch(/permission denied for function/);
    }
    await db.query('RESET ROLE');
  }

  await db.query('SET LOCAL ROLE service_role');
  for (const call of calls) expect(await call()).not.toBeNull();
});
