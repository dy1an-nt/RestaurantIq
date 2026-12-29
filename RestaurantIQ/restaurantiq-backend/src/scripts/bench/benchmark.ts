/**
 * Times GET /api/analytics/dashboard?days=30 and GET /api/analytics/channel-margins
 * for each seeded restaurant size, and writes every raw sample to a JSON file.
 *
 *   npm run build
 *   npx ts-node src/scripts/bench/benchmark.ts --label=before \
 *     --out=../docs/benchmarks/aggregations/before.json --confirm=<host:port>
 *
 * It starts the compiled server itself, so the target is always the local
 * database, and signs in as each seeded user, so requests pass through the real
 * auth and tenant middleware. Requests run one at a time over a kept-alive
 * connection. Each one is timed from send until the body is fully read, and must
 * return the same data as the first response, which is checked against SQL.
 *
 * The analytics routes have no rate limiter, so there is none to turn off.
 */
import { createClient } from '@supabase/supabase-js';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { performance } from 'perf_hooks';
import { Client } from 'pg';
import { BENCH_SIZES, buildDataset } from './dataset';
import { median, percentile } from './stats';
import { assertConfirmed, BenchTarget, resolveBenchTarget } from './target';

const PORT = 3101;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const BACKEND_DIR = path.join(__dirname, '..', '..', '..');
const SERVER_ENTRY = path.join(BACKEND_DIR, 'dist', 'server.js');

interface Totals {
  orders: number;
  revenueCents: number;
}

interface Endpoint {
  name: string;
  path: string;
  /** Totals the response reports, to compare with SQL before timing starts. */
  totals: (data: any) => Totals;
  sql: string;
}

const ENDPOINTS: Endpoint[] = [
  {
    name: 'dashboard',
    path: '/api/analytics/dashboard?days=30',
    totals: (data) => ({
      orders: data.hourlyDistribution.reduce((sum: number, h: any) => sum + h.orders, 0),
      revenueCents: data.hourlyDistribution.reduce((sum: number, h: any) => sum + h.revenue_cents, 0),
    }),
    sql: 'SELECT count(*) AS orders, sum(total_cents) AS revenue FROM orders WHERE restaurant_id = $1',
  },
  {
    name: 'channel-margins',
    path: '/api/analytics/channel-margins',
    totals: ({ summary }) => ({
      orders: summary.in_house.order_count + summary.delivery.order_count,
      revenueCents: summary.in_house.gross_cents + summary.delivery.gross_cents,
    }),
    sql: `SELECT (SELECT count(*) FROM orders WHERE restaurant_id = $1) AS orders,
                 sum(oi.quantity::bigint * oi.unit_price_cents) AS revenue
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN menu_items mi ON mi.id = oi.menu_item_id
           WHERE o.restaurant_id = $1 AND mi.cost_cents <> 0`,
  },
];

function argValue(argv: string[], name: string): string | undefined {
  return argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { cwd: BACKEND_DIR, encoding: 'utf8' }).trim();
}

/** Signs in through a one-time link, so no password is set or stored. */
async function signIn(target: BenchTarget, size: number): Promise<string> {
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(target.supabaseUrl, target.serviceRoleKey, options);
  const { data: link, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: `bench-${size}@example.test`,
  });
  if (linkError) throw new Error(`sign-in link failed: ${linkError.message}`);
  const user = createClient(target.supabaseUrl, target.serviceRoleKey, options);
  const { data, error } = await user.auth.verifyOtp({
    type: 'magiclink',
    token_hash: link.properties.hashed_token,
  });
  if (error || !data.session) throw new Error(`sign-in failed: ${error?.message ?? 'no session'}`);
  return data.session.access_token;
}

async function startServer(target: BenchTarget): Promise<ChildProcess> {
  if (!existsSync(SERVER_ENTRY)) throw new Error('dist/server.js is missing. Run `npm run build` first.');
  const inUse = await fetch(`${BASE_URL}/health`).then(() => true, () => false);
  if (inUse) throw new Error(`Port ${PORT} is already in use.`);

  const server = spawn(process.execPath, [SERVER_ENTRY], {
    // The server loads .env from its working directory. Run it somewhere
    // without one, so nothing from a hosted project's .env reaches it.
    cwd: os.tmpdir(),
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PORT: String(PORT),
      SUPABASE_URL: target.supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: target.serviceRoleKey,
      ANTHROPIC_API_KEY: 'unused-in-benchmark',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      SYNC_SCHEDULER_ENABLED: 'false',
    },
    stdio: 'ignore',
  });
  // Loading modules from a slow disk can take most of a minute. Startup is not timed.
  for (let attempt = 0; attempt < 360; attempt++) {
    if (server.exitCode !== null) throw new Error(`server exited with code ${server.exitCode}`);
    const ready = await fetch(`${BASE_URL}/health`).then((r) => r.ok, () => false);
    if (ready) return server;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  server.kill();
  throw new Error('server did not become ready');
}

async function timedGet(url: string, token: string): Promise<{ ms: number; body: string }> {
  const start = performance.now();
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.text();
  const ms = performance.now() - start;
  if (response.status !== 200) throw new Error(`${url} returned ${response.status}: ${body.slice(0, 200)}`);
  return { ms, body };
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

async function describeEnvironment(db: Client): Promise<object> {
  const { rows } = await db.query("SELECT version(), current_setting('shared_buffers') AS shared_buffers");
  const [cpus, memory, version] = run('docker', [
    'info', '--format', '{{.NCPU}}|{{.MemTotal}}|{{.ServerVersion}}',
  ]).split('|');
  return {
    machine: {
      cpu: os.cpus()[0].model,
      cores: os.cpus().length,
      memoryBytes: os.totalmem(),
      os: `${os.type()} ${os.release()} ${os.arch()}`,
    },
    docker: {
      version,
      cpus: Number(cpus),
      memoryBytes: Number(memory),
      runningContainers: run('docker', ['ps', '--format', '{{.Image}}']).split('\n'),
    },
    node: process.version,
    postgres: rows[0],
    git: {
      commit: run('git', ['rev-parse', 'HEAD']),
      uncommittedChanges: run('git', ['status', '--porcelain', '--', 'src', 'migrations']).split('\n').filter(Boolean),
    },
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const target = resolveBenchTarget();
  assertConfirmed(argv, target.databaseHost);
  const label = argValue(argv, 'label');
  const out = argValue(argv, 'out');
  if (!label || !out) throw new Error('--label and --out are required');
  const requests = Number(argValue(argv, 'requests') ?? 60);
  const warmup = Number(argValue(argv, 'warmup') ?? 10);

  const db = new Client({ connectionString: target.databaseUrl });
  await db.connect();
  let server: ChildProcess | undefined;
  try {
    const environment = await describeEnvironment(db);
    const startedAt = new Date().toISOString();
    const loadAverageAtStart = os.loadavg();
    server = await startServer(target);

    const results: object[] = [];
    for (const size of BENCH_SIZES) {
      const { restaurantId } = buildDataset(size, new Date());
      const token = await signIn(target, size);
      for (const endpoint of ENDPOINTS) {
        const url = `${BASE_URL}${endpoint.path}`;
        const first = await timedGet(url, token);
        const { rows } = await db.query(endpoint.sql, [restaurantId]);
        const expected: Totals = { orders: Number(rows[0].orders), revenueCents: Number(rows[0].revenue) };
        const actual = endpoint.totals(JSON.parse(first.body).data);
        if (expected.orders !== size || JSON.stringify(actual) !== JSON.stringify(expected)) {
          throw new Error(
            `${endpoint.name} at ${size}: got ${JSON.stringify(actual)}, SQL says ${JSON.stringify(expected)}`,
          );
        }

        for (let i = 1; i < warmup; i++) await timedGet(url, token);
        const samplesMs: number[] = [];
        for (let i = 0; i < requests; i++) {
          const { ms, body } = await timedGet(url, token);
          if (body !== first.body) throw new Error(`${endpoint.name} at ${size}: response changed during the run`);
          samplesMs.push(Number(ms.toFixed(3)));
        }

        const summary = {
          endpoint: endpoint.name,
          orders: size,
          requests,
          medianMs: median(samplesMs),
          p95Ms: percentile(samplesMs, 95),
          minMs: Math.min(...samplesMs),
          maxMs: Math.max(...samplesMs),
        };
        console.error(JSON.stringify(summary));
        results.push({
          ...summary,
          firstRequestMs: Number(first.ms.toFixed(3)),
          responseBytes: Buffer.byteLength(first.body),
          responseSha256: sha256(first.body),
          verifiedTotals: actual,
          samplesMs,
        });
      }
    }

    const outPath = path.resolve(out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(
      outPath,
      `${JSON.stringify(
        {
          label,
          startedAt,
          finishedAt: new Date().toISOString(),
          method: {
            requestsPerScenario: requests,
            warmupPerScenario: warmup,
            concurrency: 1,
            p95: 'nearest rank',
            rateLimiting: 'none on these routes',
          },
          environment: { ...environment, loadAverageAtStart, loadAverageAtEnd: os.loadavg() },
          results,
        },
        null,
        2,
      )}\n`,
    );
    console.error(`Wrote ${outPath}`);
  } finally {
    server?.kill();
    await db.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
