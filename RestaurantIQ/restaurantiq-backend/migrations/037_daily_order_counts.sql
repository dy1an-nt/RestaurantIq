-- 037_daily_order_counts.sql
-- Count a restaurant's orders for each UTC day, for insights and advisor chat.
--
-- Both used to add up daily_summaries.total_orders. That column is counted per
-- item, so an order with three items was counted three times.
--
-- Access
-- ------
-- Runs as the caller (SECURITY INVOKER) and only service_role may execute it.
-- Supabase grants EXECUTE on new functions to anon and authenticated by default,
-- so each role is revoked by name.
--
-- Deploy order
-- ------------
-- Apply this before deploying the backend that calls it. Without it, insight
-- generation and advisor chat fail. Nothing changes for the old backend.
--
-- Rollback
-- --------
-- Deploy the previous backend first, then, in a new numbered migration:
--   DROP FUNCTION IF EXISTS public.daily_order_counts(uuid, timestamptz);
--
-- Idempotent.

BEGIN;

CREATE OR REPLACE FUNCTION public.daily_order_counts(
  p_restaurant_id uuid,
  p_from          timestamptz
)
RETURNS TABLE (day date, order_count bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (o.ordered_at AT TIME ZONE 'UTC')::date, count(*)
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.ordered_at >= p_from
   GROUP BY 1
   ORDER BY 1;
$$;

REVOKE ALL ON FUNCTION public.daily_order_counts(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.daily_order_counts(uuid, timestamptz) TO service_role;

COMMIT;
