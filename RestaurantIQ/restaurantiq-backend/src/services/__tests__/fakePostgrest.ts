/**
 * A fake PostgREST server at the fetch level, for tests about reading more rows
 * than one response can carry.
 *
 * fakeSupabase.ts replaces the client, so it never builds a URL and never caps a
 * response. The bugs this fake exists to catch live in exactly those two places,
 * so tests here run the real supabase-js client and only the network is fake. It
 * models three server behaviours measured against a local Supabase stack:
 *
 *   - at most MAX_ROWS rows per response, silently
 *   - HTTP 414 when the URL is longer than MAX_URL_LENGTH
 *   - no stable order between rows that tie on the ORDER BY columns. Postgres
 *     promises none, so tied rows come back reversed on every other request.
 *
 * Supports GET with eq, gte, lte, in, not.is.null, order, limit and offset, POST
 * to the analytics SQL functions, and POST to a table, which appends the rows.
 * Anything else throws, so a test cannot pass on a filter that was ignored.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { fakeAnalyticsRpc } from './rawAggregation';

export const MAX_ROWS = 1000;
export const MAX_URL_LENGTH = 8192;

type Row = Record<string, any>;

const MODIFIERS = new Set(['select', 'order', 'limit', 'offset']);

function matchesFilter(row: Row, column: string, filter: string): boolean {
  const [, op, value] = /^(\w+)\.(.*)$/s.exec(filter) ?? [];
  if (filter === 'not.is.null') return row[column] != null;
  if (op === 'eq') return String(row[column]) === value;
  if (op === 'gte') return row[column] >= value;
  if (op === 'lte') return row[column] <= value;
  if (op === 'in') return value.slice(1, -1).split(',').includes(String(row[column]));
  throw new Error(`fakePostgrest: unsupported filter ${column}=${filter}`);
}

export interface FakePostgrest {
  client: SupabaseClient;
  seed(table: string, rows: Row[]): void;
  rows(table: string): Row[];
  reset(): void;
}

export function createFakePostgrest(): FakePostgrest {
  let tables: Record<string, Row[]> = {};
  let requests = 0;

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = input instanceof Request ? input.url : String(input);
    const rpcName = /\/rpc\/(\w+)$/.exec(href)?.[1];
    if (rpcName && init?.method === 'POST') {
      const result = fakeAnalyticsRpc(tables, rpcName, JSON.parse(String(init.body)));
      return new Response(JSON.stringify(result), { headers: { 'content-type': 'application/json' } });
    }
    if (init?.method === 'POST') {
      const table = new URL(href).pathname.split('/').pop() as string;
      (tables[table] ??= []).push(...[JSON.parse(String(init.body))].flat());
      return new Response(null, { status: 201 });
    }
    if (init?.method && init.method !== 'GET') throw new Error(`fakePostgrest: ${init.method} is not supported`);
    if (href.length > MAX_URL_LENGTH) return new Response('URI too long\n', { status: 414 });

    const url = new URL(href);
    const table = url.pathname.split('/').pop() as string;
    const filters = Array.from(url.searchParams).filter(([key]) => !MODIFIERS.has(key));
    let rows = (tables[table] ?? []).filter((row) => filters.every(([col, f]) => matchesFilter(row, col, f)));

    const order = (url.searchParams.get('order') ?? '').split(',').filter(Boolean);
    if (requests++ % 2 === 1) rows.reverse();
    rows.sort((a, b) => {
      for (const term of order) {
        const [col, direction] = term.split('.');
        if (a[col] === b[col]) continue;
        return (a[col] < b[col] ? -1 : 1) * (direction === 'desc' ? -1 : 1);
      }
      return 0;
    });

    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? MAX_ROWS), MAX_ROWS);
    rows = rows.slice(offset, offset + limit);

    return new Response(JSON.stringify(rows), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  return {
    client: createClient('http://127.0.0.1:54321', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: fakeFetch },
    }),
    seed: (table, rows) => {
      (tables[table] ??= []).push(...rows);
    },
    rows: (table) => tables[table] ?? [],
    reset: () => {
      tables = {};
      requests = 0;
    },
  };
}
