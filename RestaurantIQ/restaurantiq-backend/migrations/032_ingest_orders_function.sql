-- 032_ingest_orders_function.sql
-- Save a batch of orders and their line items in one transaction.
--
-- Orders and lines used to be two API requests. If the second failed, the orders
-- stayed without lines, and the retry skipped them because they already existed.
-- One line with quantity 0.5 was enough, because quantity was an integer and
-- Square sells by weight.
--
-- ingest_orders(restaurant, source, orders)
--   * inserts orders that are new, ignoring ones already stored
--   * adds lines to any order in the batch that has none, which covers both new
--     orders and ones an earlier failure left empty
--   * returns { inserted, repaired, dates }, dates being the UTC days affected
--   * raises, saving nothing, if a line names another restaurant's menu item
--
-- Each element of p_orders:
--   { external_id, total_cents, ordered_at,
--     items: [{ menu_item_id, quantity, unit_price_cents }] }
--
-- quantity and daily_summaries.total_quantity become NUMERIC with 5 decimal
-- places, the precision Square documents. Money columns stay integer cents, and
-- the backend rounds each line to a whole cent.
--
-- Access
-- ------
-- Supabase grants EXECUTE on new public functions to anon and authenticated by
-- name, so each role is revoked by name. The function runs as the caller.
--
-- Locking
-- -------
-- Changing the column type rewrites order_items and daily_summaries, and both
-- are unavailable meanwhile. Run it when syncs are quiet.
--
-- Deploy order
-- ------------
-- Apply before deploying the backend that calls it, and deploy soon after. The
-- old backend can now store a fractional line, but it does not round revenue, so
-- its daily_summaries write is rejected and that restaurant's syncs fail until
-- the new backend is live. Nothing is lost. The next sync succeeds.
--
-- Rollback
-- --------
-- Deploy a backend that does not call ingest_orders first. It must still round
-- each quantity * unit_price_cents to a whole cent, or syncs fail for any
-- restaurant with a fractional line in its recompute window. Then:
--   DROP FUNCTION IF EXISTS public.ingest_orders(uuid, text, jsonb);
-- Leave the columns NUMERIC. Going back to INTEGER would round stored quantities.
--
-- Idempotent.

BEGIN;

DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'order_items' AND column_name = 'quantity') = 'integer' THEN
    ALTER TABLE public.order_items ALTER COLUMN quantity TYPE NUMERIC(12, 5);
  END IF;

  IF (SELECT data_type FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'daily_summaries' AND column_name = 'total_quantity') = 'integer' THEN
    ALTER TABLE public.daily_summaries ALTER COLUMN total_quantity TYPE NUMERIC(14, 5);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ingest_orders(
  p_restaurant_id uuid,
  p_source        text,
  p_orders        jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_with_lines text[];
  v_inserted   uuid[];
  v_empty      uuid[];
  v_dates      jsonb;
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_orders) e WHERE e ->> 'external_id' IS NULL
  ) THEN
    RAISE EXCEPTION 'ingest_orders: every order needs an external_id';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_orders) e
     CROSS JOIN LATERAL jsonb_array_elements(e -> 'items') i
      LEFT JOIN public.menu_items m
        ON m.id = (i ->> 'menu_item_id')::uuid
       AND m.restaurant_id = p_restaurant_id
     WHERE m.id IS NULL
  ) THEN
    RAISE EXCEPTION 'ingest_orders: a line item names a missing menu item or one from another restaurant';
  END IF;

  -- Every call inserts in the same order, so two overlapping calls queue behind
  -- each other instead of deadlocking.
  WITH ins AS (
    INSERT INTO public.orders (restaurant_id, source, external_id, total_cents, ordered_at)
    SELECT p_restaurant_id, p_source, r.external_id, r.total_cents, r.ordered_at
      FROM jsonb_to_recordset(p_orders)
        AS r(external_id text, total_cents integer, ordered_at timestamptz)
     ORDER BY r.external_id
    ON CONFLICT (restaurant_id, source, external_id) DO NOTHING
    RETURNING id
  )
  SELECT coalesce(array_agg(ins.id), '{}') INTO v_inserted FROM ins;

  -- An array, not a subquery on the payload, so the unique index on orders is used.
  -- The planner compared every stored order with every payload row otherwise.
  SELECT coalesce(array_agg(e ->> 'external_id'), '{}') INTO v_with_lines
    FROM jsonb_array_elements(p_orders) e
   WHERE jsonb_array_length(e -> 'items') > 0;

  -- Lock the orders that have no lines but should.
  SELECT coalesce(array_agg(l.id), '{}') INTO v_empty
    FROM (
      SELECT o.id
        FROM public.orders o
       WHERE o.restaurant_id = p_restaurant_id
         AND o.source = p_source
         AND o.external_id = ANY (v_with_lines)
         AND NOT EXISTS (SELECT 1 FROM public.order_items x WHERE x.order_id = o.id)
       ORDER BY o.id
         FOR UPDATE
    ) l;

  -- Another call may have filled them while this one waited for the lock. This is
  -- a new statement, so it sees those lines, and it has to check again.
  SELECT coalesce(array_agg(u.id), '{}') INTO v_empty
    FROM unnest(v_empty) AS u(id)
   WHERE NOT EXISTS (SELECT 1 FROM public.order_items x WHERE x.order_id = u.id);

  INSERT INTO public.order_items (order_id, menu_item_id, quantity, unit_price_cents)
  SELECT o.id, i.menu_item_id, i.quantity, i.unit_price_cents
    FROM (
      SELECT DISTINCT ON (e ->> 'external_id')
             e ->> 'external_id' AS external_id, e -> 'items' AS items
        FROM jsonb_array_elements(p_orders) e
       ORDER BY e ->> 'external_id'
    ) p
    JOIN public.orders o
      ON o.restaurant_id = p_restaurant_id
     AND o.source = p_source
     AND o.external_id = p.external_id
   CROSS JOIN LATERAL jsonb_to_recordset(p.items)
      AS i(menu_item_id uuid, quantity numeric, unit_price_cents integer)
   WHERE o.id = ANY (v_empty);

  SELECT coalesce(jsonb_agg(d.day ORDER BY d.day), '[]'::jsonb) INTO v_dates
    FROM (
      SELECT DISTINCT (o.ordered_at AT TIME ZONE 'UTC')::date AS day
        FROM public.orders o
       WHERE o.id = ANY (v_inserted) OR o.id = ANY (v_empty)
    ) d;

  RETURN jsonb_build_object(
    'inserted', cardinality(v_inserted),
    'repaired', (SELECT count(*) FROM unnest(v_empty) AS u(id) WHERE NOT u.id = ANY (v_inserted)),
    'dates', v_dates
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_orders(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_orders(uuid, text, jsonb) TO service_role;

COMMIT;
