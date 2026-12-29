/**
 * Adds the `ingest_orders` SQL function (migration 032) to the in-memory
 * Supabase fake, answered from the fake's own tables.
 *
 * It mirrors the function's contract so persistence.ts can be tested without a
 * database. The SQL itself is tested in ingestOrders.dbtest.ts. Any other
 * function name is passed on to the fake's own `rpc`, if it has one.
 */
type Row = Record<string, any>;

export const withIngestRpc = (fake: any): any => {
  const passThrough = fake.rpc?.bind(fake);

  const ingestOrders = async (args: Row) => {
    const { p_restaurant_id, p_source, p_orders } = args;
    let inserted = 0;
    let repaired = 0;
    const dates = new Set<string>();

    for (const o of p_orders as Row[]) {
      const { data: existing } = await fake
        .from('orders')
        .select('id')
        .eq('restaurant_id', p_restaurant_id)
        .eq('source', p_source)
        .eq('external_id', o.external_id)
        .maybeSingle();

      let orderId = existing?.id;
      if (!orderId) {
        const { data } = await fake
          .from('orders')
          .insert({
            restaurant_id: p_restaurant_id,
            source: p_source,
            external_id: o.external_id,
            total_cents: o.total_cents,
            ordered_at: o.ordered_at,
          })
          .select('id')
          .single();
        orderId = data.id;
        inserted++;
        dates.add(o.ordered_at.split('T')[0]);
      }

      const { data: lines } = await fake.from('order_items').select('id').eq('order_id', orderId);
      if (lines.length > 0 || o.items.length === 0) continue;
      await fake.from('order_items').insert(o.items.map((i: Row) => ({ order_id: orderId, ...i })));
      if (existing) {
        repaired++;
        dates.add(o.ordered_at.split('T')[0]);
      }
    }
    return { data: { inserted, repaired, dates: Array.from(dates) }, error: null };
  };

  fake.rpcCalls = [] as Array<{ fn: string; args: Row }>;
  fake.rpc = (fn: string, args: Row) => {
    fake.rpcCalls.push({ fn, args });
    if (fn === 'ingest_orders') return ingestOrders(args);
    if (passThrough) return passThrough(fn, args);
    return Promise.resolve({ data: null, error: { message: `unknown function ${fn}` } });
  };
  return fake;
};
