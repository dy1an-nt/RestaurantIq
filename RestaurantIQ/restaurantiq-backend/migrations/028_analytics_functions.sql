-- 028_analytics_functions.sql
-- Group raw orders in Postgres instead of sending every row to Node.
--
--   channel_sales  used by GET /api/analytics/channel-margins
--   hourly_sales   used by GET /api/analytics/dashboard (hourlyDistribution)
--
-- Both return sums only. Which sources count as delivery, cost, commission and
-- fee rules all stay in TypeScript (services/channelMarginService.ts).
--
-- Access
-- ------
-- Supabase grants EXECUTE on new public functions to anon and authenticated by
-- default, so revoking from PUBLIC is not enough. Each role is revoked by name.
-- The functions run as the caller (SECURITY INVOKER), so row-level security
-- still applies if a grant is ever added by mistake.
--
-- Deploy order
-- ------------
-- Apply this before deploying the backend that calls it. Nothing changes for
-- the old backend.
--
-- Rollback
-- --------
-- Deploy the previous backend first, then:
--   DROP FUNCTION IF EXISTS public.channel_sales(uuid, timestamptz);
--   DROP FUNCTION IF EXISTS public.hourly_sales(uuid, timestamptz, timestamptz);
-- Put the drops in a new numbered migration. If they are run by hand, the
-- runner still lists 028 as applied and will not create the functions again.
--
-- Idempotent.

BEGIN;

-- One JSON value rather than rows, so PostgREST's row cap cannot cut off a
-- restaurant with many menu items. order_items has no restaurant_id, so it is
-- only reached through orders that belong to the restaurant.
--
-- Each line is rounded to a whole cent before it is added up, the same rule
-- ingestion uses for daily_summaries. The numeric cast gives the same result
-- whether quantity is an integer or a decimal column, and cannot overflow.
CREATE OR REPLACE FUNCTION public.channel_sales(
  p_restaurant_id uuid,
  p_since         timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH scoped AS (
    SELECT o.id, o.source
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.ordered_at >= p_since
  ),
  order_counts AS (
    SELECT s.source, count(*) AS order_count
      FROM scoped s
     GROUP BY s.source
  ),
  item_sales AS (
    SELECT oi.menu_item_id,
           s.source,
           sum(oi.quantity) AS units,
           sum(round(oi.quantity::numeric * oi.unit_price_cents))::bigint AS gross_cents
      FROM scoped s
      JOIN public.order_items oi ON oi.order_id = s.id
     WHERE oi.menu_item_id IS NOT NULL
     GROUP BY oi.menu_item_id, s.source
  )
  SELECT jsonb_build_object(
    'orders', coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM order_counts c), '[]'::jsonb),
    'items',  coalesce((SELECT jsonb_agg(to_jsonb(i)) FROM item_sales i), '[]'::jsonb)
  );
$$;

-- At most 168 rows (7 days x 24 hours). Ordered by the first order in each
-- cell, which is the order the endpoint has always returned them in.
CREATE OR REPLACE FUNCTION public.hourly_sales(
  p_restaurant_id uuid,
  p_from          timestamptz,
  p_to            timestamptz
)
RETURNS TABLE (day integer, hour integer, revenue_cents bigint, orders bigint)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT extract(dow  FROM o.ordered_at AT TIME ZONE 'UTC')::integer,
         extract(hour FROM o.ordered_at AT TIME ZONE 'UTC')::integer,
         sum(o.total_cents)::bigint,
         count(*)
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.ordered_at >= p_from
     AND o.ordered_at <= p_to
   GROUP BY 1, 2
   ORDER BY min(o.ordered_at);
$$;

REVOKE ALL ON FUNCTION public.channel_sales(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hourly_sales(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.channel_sales(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.hourly_sales(uuid, timestamptz, timestamptz) TO service_role;

COMMIT;
