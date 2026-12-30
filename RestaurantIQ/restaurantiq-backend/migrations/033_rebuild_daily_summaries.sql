-- 033_rebuild_daily_summaries.sql
-- Restore daily totals that syncs overwrote or deleted.
--
-- Each sync used to rebuild its oldest day from only part of that day's orders,
-- so totals 30 or more days old were too low or missing (bug #21 in bugs.md).
-- That bug never touched orders or order_items, so this recalculates every
-- (restaurant, item, UTC day) total from them.
--
-- The grouping matches recomputeRange() in services/ingestion/persistence.ts:
-- each line is rounded to a whole cent before it is added, and lines with no
-- menu item are skipped.
--
-- It deletes nothing. A summary row with no orders behind it, such as seeded
-- data, stays as it is. Rows that are already correct are not rewritten.
--
-- Locking
-- -------
-- Summary writes wait until this finishes, and reads continue. Without the lock,
-- a sync that saved new orders during the run could have its newer total
-- replaced by one calculated before those orders existed.
--
-- Deploy order
-- ------------
-- Deploy the backend that recalculates whole days first. The old backend would
-- damage the oldest day again on its next sync. Run it when syncs are quiet.
--
-- Rollback
-- --------
-- No schema change. The previous totals are not kept, so restore
-- daily_summaries from the backup taken before the run if they are needed.
--
-- Idempotent.

BEGIN;

LOCK TABLE public.daily_summaries IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO public.daily_summaries AS s
  (restaurant_id, menu_item_id, date, total_quantity, total_revenue_cents, total_orders)
SELECT o.restaurant_id,
       i.menu_item_id,
       (o.ordered_at AT TIME ZONE 'UTC')::date,
       sum(i.quantity),
       sum(round(i.quantity::numeric * i.unit_price_cents)),
       count(DISTINCT o.id)
  FROM public.orders o
  JOIN public.order_items i ON i.order_id = o.id
 WHERE i.menu_item_id IS NOT NULL
 GROUP BY 1, 2, 3
ON CONFLICT (restaurant_id, menu_item_id, date) DO UPDATE
   SET total_quantity      = EXCLUDED.total_quantity,
       total_revenue_cents = EXCLUDED.total_revenue_cents,
       total_orders        = EXCLUDED.total_orders
 WHERE (s.total_quantity, s.total_revenue_cents, s.total_orders)
       IS DISTINCT FROM
       (EXCLUDED.total_quantity, EXCLUDED.total_revenue_cents, EXCLUDED.total_orders);

COMMIT;
