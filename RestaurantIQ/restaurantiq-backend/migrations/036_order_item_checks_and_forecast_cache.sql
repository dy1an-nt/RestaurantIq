-- 036_order_item_checks_and_forecast_cache.sql
-- Reject negative order lines, keep one forecast per restaurant, and drop an
-- index that a unique constraint already provides.
--
-- THIS DELETES ROWS. Every forecast_cache row except the newest one for each
-- restaurant is removed, and cannot be recovered. The app only ever reads the
-- newest. "Newest" is the latest generated_at, then the highest id.
--
-- order_items
-- -----------
-- quantity and unit_price_cents must not be negative. Zero stays valid, for
-- free and comped items. orders.total_cents is not constrained, because a
-- refund may be negative.
--
-- A provider line that breaks a check makes ingest_orders fail, which saves
-- nothing from that batch, and every retry of the sync fails the same way.
--
-- The checks are added NOT VALID, so existing rows are not read and cannot fail
-- this migration. New and updated rows are checked. That includes the update
-- made when a menu item is deleted, so deleting an item that has a bad stored
-- line fails until the line is corrected. To list bad rows:
--   SELECT o.restaurant_id, o.source, o.external_id, i.id, i.menu_item_id,
--          i.quantity, i.unit_price_cents
--     FROM order_items i JOIN orders o ON o.id = i.order_id
--    WHERE i.quantity < 0 OR i.unit_price_cents < 0;
-- When it returns nothing, a later migration can validate the checks without
-- blocking reads or writes:
--   ALTER TABLE public.order_items VALIDATE CONSTRAINT order_items_quantity_check;
--   ALTER TABLE public.order_items VALIDATE CONSTRAINT order_items_unit_price_cents_check;
-- It is not done here because the lock taken to add the checks would be held
-- for the whole scan.
--
-- forecast_cache
-- --------------
-- A trigger removes the restaurant's old row before an insert. The backend that
-- predates this migration saves with a plain insert, which the unique
-- constraint alone would reject, so "Refresh forecast" and the demo refresh
-- would fail until the deploy. The trigger also lets that backend be rolled
-- back to. Once no deployed backend inserts, a later migration may drop it.
--
-- Locking
-- -------
-- order_items is locked only to record the checks. forecast_cache takes no
-- writes while old rows are deleted and the constraint is built. restaurants is
-- locked briefly to drop the index, and is taken last so it is held shortest.
-- All locks last until commit. If one is not granted within 5 seconds the
-- migration stops, changing nothing. Run it again when syncs are quiet.
--
-- Deploy order
-- ------------
-- Apply before deploying. The new backend upserts on restaurant_id, which fails
-- without the constraint. The old backend keeps working after this.
--
-- Rollback
-- --------
-- The backend can be rolled back without touching the database. To remove the
-- changes, deploy the old backend first, then:
--   DROP TRIGGER IF EXISTS forecast_cache_replace_previous ON public.forecast_cache;
--   DROP FUNCTION IF EXISTS public.forecast_cache_replace_previous();
--   ALTER TABLE public.forecast_cache DROP CONSTRAINT IF EXISTS forecast_cache_restaurant_id_key;
--   ALTER TABLE public.order_items DROP CONSTRAINT IF EXISTS order_items_quantity_check;
--   ALTER TABLE public.order_items DROP CONSTRAINT IF EXISTS order_items_unit_price_cents_check;
--   CREATE INDEX IF NOT EXISTS restaurants_user_id_idx ON public.restaurants (user_id);
-- Deleted forecasts do not come back. A refresh generates a new one.
--
-- Idempotent.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Added only if missing. Dropping and re-adding would undo a later VALIDATE.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.order_items'::regclass
       AND conname = 'order_items_quantity_check'
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_quantity_check CHECK (quantity >= 0) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.order_items'::regclass
       AND conname = 'order_items_unit_price_cents_check'
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_unit_price_cents_check CHECK (unit_price_cents >= 0) NOT VALID;
  END IF;
END $$;

-- Blocks writers but not readers, so no forecast can arrive between the delete
-- and the constraint.
LOCK TABLE public.forecast_cache IN SHARE ROW EXCLUSIVE MODE;

DELETE FROM public.forecast_cache f
 USING (
   SELECT id,
          row_number() OVER (PARTITION BY restaurant_id ORDER BY generated_at DESC, id DESC) AS position
     FROM public.forecast_cache
 ) ranked
 WHERE f.id = ranked.id
   AND ranked.position > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.forecast_cache'::regclass
       AND conname = 'forecast_cache_restaurant_id_key'
  ) THEN
    ALTER TABLE public.forecast_cache
      ADD CONSTRAINT forecast_cache_restaurant_id_key UNIQUE (restaurant_id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.forecast_cache_replace_previous()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.forecast_cache WHERE restaurant_id = NEW.restaurant_id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.forecast_cache_replace_previous() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS forecast_cache_replace_previous ON public.forecast_cache;
CREATE TRIGGER forecast_cache_replace_previous
  BEFORE INSERT ON public.forecast_cache
  FOR EACH ROW EXECUTE FUNCTION public.forecast_cache_replace_previous();

-- Only when the constraint that replaces it is there.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.restaurants'::regclass
       AND conname = 'restaurants_user_id_key'
       AND contype = 'u'
  ) THEN
    DROP INDEX IF EXISTS public.restaurants_user_id_idx;
  END IF;
END $$;

COMMIT;
