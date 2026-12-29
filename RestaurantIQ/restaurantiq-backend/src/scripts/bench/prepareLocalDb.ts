/**
 * Creates the pre-002 base tables in an empty local database, so the tracked
 * migration runner can apply 002 onward. See localBaseSchema.sql for why.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { Client } from 'pg';
import { assertConfirmed, resolveBenchTarget } from './target';

async function main(): Promise<void> {
  const target = resolveBenchTarget();
  assertConfirmed(process.argv.slice(2), target.databaseHost);

  const client = new Client({ connectionString: target.databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ present: boolean }>(
      "SELECT to_regclass('public.restaurants') IS NOT NULL AS present",
    );
    if (rows[0].present) {
      console.error('Base tables already exist. Nothing to do.');
      return;
    }
    await client.query(readFileSync(path.join(__dirname, 'localBaseSchema.sql'), 'utf8'));
    console.error('Created base tables.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
