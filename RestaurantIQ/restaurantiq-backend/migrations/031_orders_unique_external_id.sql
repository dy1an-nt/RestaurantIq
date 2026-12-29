-- 031_orders_unique_external_id.sql
-- Make the database reject a second copy of the same provider order.
--
-- Deduplication was a read followed by an insert, so two overlapping syncs could
-- both miss an order and both insert it. The constraint also gives
-- ingest_orders (migration 032) its ON CONFLICT target. Orders without an
-- external_id are not affected, because NULLs never conflict.
--
-- It replaces orders_restaurant_external_id_idx. Lookups by provider order id
-- always filter on source as well.
--
-- Existing duplicates
-- -------------------
-- This stops with an error, changing nothing, if duplicates exist. It does not
-- delete them, because which copy holds the line items has to be checked first.
-- To list them:
--   SELECT o.restaurant_id, o.source, o.external_id,
--          array_agg(o.id ORDER BY o.created_at) AS order_ids,
--          array_agg((SELECT count(*) FROM order_items i WHERE i.order_id = o.id)
--                    ORDER BY o.created_at) AS line_counts
--     FROM orders o
--    WHERE o.external_id IS NOT NULL
--    GROUP BY 1, 2, 3
--   HAVING count(*) > 1;
--
-- Locking
-- -------
-- Reads and writes on orders wait while the index builds.
--
-- Rollback
-- --------
-- Deploy the backend that does not call ingest_orders first, then:
--   CREATE INDEX IF NOT EXISTS orders_restaurant_external_id_idx
--     ON orders (restaurant_id, external_id) WHERE external_id IS NOT NULL;
--   ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_restaurant_source_external_id_key;
--
-- Idempotent.

BEGIN;

DO $$
DECLARE
  duplicated BIGINT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.orders'::regclass
       AND conname = 'orders_restaurant_source_external_id_key'
  ) THEN
    RETURN;
  END IF;

  -- Block writers now, so no duplicate can arrive between the check and the build.
  LOCK TABLE public.orders IN SHARE ROW EXCLUSIVE MODE;

  SELECT count(*) INTO duplicated
    FROM (
      SELECT 1
        FROM public.orders
       WHERE external_id IS NOT NULL
       GROUP BY restaurant_id, source, external_id
      HAVING count(*) > 1
    ) d;

  IF duplicated > 0 THEN
    RAISE EXCEPTION '% provider order(s) are stored more than once. Nothing was changed. The query in the header of 031_orders_unique_external_id.sql lists them.', duplicated;
  END IF;

  ALTER TABLE public.orders
    ADD CONSTRAINT orders_restaurant_source_external_id_key
    UNIQUE (restaurant_id, source, external_id);
END $$;

DROP INDEX IF EXISTS orders_restaurant_external_id_idx;

COMMIT;
