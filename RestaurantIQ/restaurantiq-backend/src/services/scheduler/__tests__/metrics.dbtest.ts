/**
 * Tests for the sync_metrics function in migration 034, against a real local
 * Postgres.
 *
 *   npm run test:db     (needs a local Supabase and .env.bench)
 *
 * Every test runs in a transaction that is rolled back, and creates the function
 * again from the migration file, as analyticsFunctions.dbtest.ts does.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { Client } from 'pg';
import { resolveBenchTarget } from '../../../scripts/bench/target';

const MIGRATION = readFileSync(
  path.join(__dirname, '..', '..', '..', '..', 'migrations', '034_sync_metrics_function.sql'),
  'utf8',
).replace(/^(BEGIN|COMMIT);$/gm, '');

let db: Client;

beforeAll(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db = new Client({ connectionString: resolveBenchTarget().databaseUrl });
  await db.connect();
});
afterAll(() => db.end());
beforeEach(async () => {
  await db.query('BEGIN');
  await db.query('DROP FUNCTION IF EXISTS sync_metrics(uuid)');
  await db.query(MIGRATION);
});
afterEach(() => db.query('ROLLBACK'));

interface Job {
  status: string;
  duration_ms: number | null;
  retry_count: number;
  completed_at: string | null;
}

async function createRestaurant(): Promise<string> {
  const [userId, restaurantId] = [randomUUID(), randomUUID()];
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, `${userId}@example.test`]);
  await db.query("INSERT INTO restaurants (id, user_id, name) VALUES ($1, $2, 'T')", [restaurantId, userId]);
  return restaurantId;
}

async function insertJobs(restaurantId: string, jobs: Job[]): Promise<void> {
  await db.query(
    `INSERT INTO sync_jobs (restaurant_id, provider, status, duration_ms, retry_count, completed_at)
     SELECT $1, 'square', r.status, r.duration_ms, r.retry_count, r.completed_at
       FROM json_populate_recordset(NULL::sync_jobs, $2) r`,
    [restaurantId, JSON.stringify(jobs)],
  );
}

const metrics = async (restaurantId: string) =>
  (await db.query('SELECT sync_metrics($1) AS result', [restaurantId])).rows[0].result;

/** The calculation the backend used to run over the rows it had read. */
function inNode(rows: Job[]) {
  const successful = rows.filter((r) => r.status === 'success');
  const failed = rows.filter((r) => r.status === 'failed' || r.status === 'failed_permanently');
  const durations = successful.map((r) => r.duration_ms).filter((d): d is number => d !== null);
  const latest = (jobs: Job[]) =>
    jobs.map((r) => r.completed_at).filter(Boolean).sort().reverse()[0] ?? null;
  return {
    total_syncs: rows.filter((r) =>
      ['success', 'failed', 'failed_permanently', 'skipped'].includes(r.status),
    ).length,
    successful_syncs: successful.length,
    failed_syncs: failed.length,
    average_duration_ms: durations.length
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0,
    retry_count: rows.reduce((sum, r) => sum + r.retry_count, 0),
    active_sync_count: rows.filter((r) => r.status === 'running').length,
    last_successful_sync_at: latest(successful),
    last_failed_sync_at: latest(failed),
  };
}

const STATUSES = ['pending', 'running', 'success', 'failed', 'pending_retry', 'failed_permanently', 'skipped'];

const generatedJobs = (count: number): Job[] =>
  Array.from({ length: count }, (_, i) => ({
    status: STATUSES[i % STATUSES.length],
    duration_ms: i % 11 === 0 ? null : (i * 7919) % 90_000,
    retry_count: i % 4,
    // Not in insertion order, and written as PostgREST writes timestamps.
    completed_at:
      i % 13 === 0
        ? null
        : new Date(Date.UTC(2026, 0, 1) + ((i * 7907) % 20_000) * 61_001)
            .toISOString()
            .replace('Z', '+00:00'),
  }));

it('matches the Node calculation over 5,000 jobs', async () => {
  const restaurantId = await createRestaurant();
  const jobs = generatedJobs(5000);
  await insertJobs(restaurantId, jobs);

  const result = await metrics(restaurantId);
  const expected = inNode(jobs);
  const instant = (t: string | null) => (t === null ? null : Date.parse(t));

  expect({
    ...result,
    last_successful_sync_at: instant(result.last_successful_sync_at),
    last_failed_sync_at: instant(result.last_failed_sync_at),
  }).toEqual({
    ...expected,
    last_successful_sync_at: instant(expected.last_successful_sync_at),
    last_failed_sync_at: instant(expected.last_failed_sync_at),
  });
});

it('rounds a half millisecond up, as Math.round did', async () => {
  const restaurantId = await createRestaurant();
  const job = { status: 'success', retry_count: 0, completed_at: null };
  await insertJobs(restaurantId, [{ ...job, duration_ms: 2 }, { ...job, duration_ms: 3 }]);

  expect((await metrics(restaurantId)).average_duration_ms).toBe(3);
});

it("counts only the restaurant's own jobs, and gives zeros when it has none", async () => {
  const [mine, other] = [await createRestaurant(), await createRestaurant()];
  await insertJobs(other, generatedJobs(50));

  expect(await metrics(mine)).toEqual(inNode([]));
});

it.each(['anon', 'authenticated'])('%s cannot execute the function', async (role) => {
  await db.query(`SET LOCAL ROLE ${role}`);
  await expect(db.query('SELECT sync_metrics(gen_random_uuid())')).rejects.toThrow(
    /permission denied for function/,
  );
});

it('grants execute to nobody but the owner and service_role', async () => {
  const { rows } = await db.query(
    `SELECT DISTINCT coalesce(r.rolname, 'PUBLIC') AS grantee
       FROM pg_proc p
       CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       LEFT JOIN pg_roles r ON r.oid = a.grantee
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname = 'sync_metrics'
        AND a.grantee <> p.proowner`,
  );
  expect(rows).toEqual([{ grantee: 'service_role' }]);
  await db.query('SET LOCAL ROLE service_role');
  await expect(db.query('SELECT sync_metrics(gen_random_uuid())')).resolves.toBeDefined();
});
