/** Rows per request. Matches PostgREST's usual per-response row cap. */
const PAGE_SIZE = 1000;

/**
 * Read every row of a query, one page at a time. PostgREST caps an unranged
 * select at about 1,000 rows and reports no error, so any read that needs all
 * of its rows has to page.
 *
 * `build` must apply `.range(from, to)` and an `.order()` that ends in a unique
 * column, usually `id`. Postgres can return tied rows in a different order for
 * each page, which skips some rows and repeats others.
 */
export async function selectAllPaged<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const results: T[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    for (const row of rows) results.push(row);
    if (rows.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return results;
}
