-- 039_base_table_cleanup.sql
-- Correct two leftovers from the tables that were created by hand (001).
--
-- daily_summaries has two unique constraints on the same three columns, so every
-- write maintains two identical indexes. This drops the unnamed original and
-- keeps daily_summaries_restaurant_item_date_key (014). Upserts name the columns,
-- not the constraint, so they use the one that is left.
--
-- order_items.order_id allows null. A line with no order belongs to no
-- restaurant, and no query would ever count it.
--
-- Existing data
-- -------------
-- If a line without an order exists, this fails and changes nothing. Look at the
-- line before deciding what to do with it.
--
-- Locking
-- -------
-- Writes to both tables wait while it runs, and reads wait briefly. If a lock is
-- not granted within 5 seconds it stops, changing nothing, and can be run again.
--
-- Deploy order: independent of the backend.
--
-- Rollback
-- --------
-- In a new numbered migration, drop NOT NULL from order_items.order_id. The
-- duplicate constraint has nothing to restore.
--
-- Idempotent.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.daily_summaries
  DROP CONSTRAINT IF EXISTS daily_summaries_restaurant_id_menu_item_id_date_key;

ALTER TABLE public.order_items ALTER COLUMN order_id SET NOT NULL;

COMMIT;
