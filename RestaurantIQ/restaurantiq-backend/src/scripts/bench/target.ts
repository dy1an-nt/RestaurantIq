/**
 * Database target guard for the local benchmark scripts.
 *
 * The backend `.env` usually points at a hosted Supabase project, so these
 * scripts never read DATABASE_URL or SUPABASE_URL. They read BENCH_* variables,
 * from the shell or from the gitignored `.env.bench`, and refuse any host that
 * is not loopback. Scripts that write also need `--confirm=<host:port>` to match
 * the printed target, so a write always names the database it is aimed at.
 */
import path from 'path';
import dotenv from 'dotenv';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface BenchTarget {
  databaseUrl: string;
  supabaseUrl: string;
  serviceRoleKey: string;
  /** host:port of the Postgres server, safe to print. */
  databaseHost: string;
  /** host:port of the Supabase API, safe to print. */
  apiHost: string;
}

/** Returns host:port, or throws when the URL is not a loopback address. */
export function assertLoopback(name: string, rawUrl: string | undefined): string {
  if (!rawUrl) throw new Error(`${name} is required (set it in .env.bench)`);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    // The raw value may hold a password, so it stays out of the message.
    throw new Error(`${name} is not a valid URL`);
  }
  // node-postgres lets the query string override the host and port, and parses a
  // URL with surrounding spaces differently from URL(). Either one would connect
  // somewhere other than the address checked and printed here.
  if (url.search || rawUrl !== rawUrl.trim()) {
    throw new Error(`${name} must not have a query string or surrounding spaces`);
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`${name} points at "${url.hostname}". These scripts only run against localhost.`);
  }
  return `${url.hostname}:${url.port || '(default port)'}`;
}

export function assertConfirmed(argv: string[], databaseHost: string): void {
  if (!argv.includes(`--confirm=${databaseHost}`)) {
    throw new Error(`Nothing written. Re-run with --confirm=${databaseHost} to write to this database.`);
  }
}

export function resolveBenchTarget(): BenchTarget {
  dotenv.config({ path: path.join(__dirname, '..', '..', '..', '.env.bench') });
  const databaseHost = assertLoopback('BENCH_DATABASE_URL', process.env.BENCH_DATABASE_URL);
  const apiHost = assertLoopback('BENCH_SUPABASE_URL', process.env.BENCH_SUPABASE_URL);
  const serviceRoleKey = process.env.BENCH_SERVICE_ROLE_KEY;
  if (!serviceRoleKey) throw new Error('BENCH_SERVICE_ROLE_KEY is required (set it in .env.bench)');

  console.error(`Database host: ${databaseHost}`);
  console.error(`Supabase API:  ${apiHost}`);
  return {
    databaseUrl: process.env.BENCH_DATABASE_URL as string,
    supabaseUrl: process.env.BENCH_SUPABASE_URL as string,
    serviceRoleKey,
    databaseHost,
    apiHost,
  };
}
