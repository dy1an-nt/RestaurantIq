-- 034_sync_metrics_function.sql
-- Add up a restaurant's sync history in Postgres instead of in Node.
--
--   sync_metrics  used by GET /api/integrations/sync-metrics
--
-- sync_jobs keeps one row per attempt, forever. Reading a restaurant's rows
-- through the API stops at the server's row cap without an error, so the counts,
-- the average and the last success and failure times came from an arbitrary part
-- of the history.
--
-- The function returns one JSON object:
--   total_syncs              success, failed, failed_permanently and skipped
--   successful_syncs         success
--   failed_syncs             failed and failed_permanently
--   average_duration_ms      mean over successful jobs that have a duration,
--                            halves rounded up, 0 if there are none
--   retry_count              sum over jobs of every status
--   active_sync_count        running
--   last_successful_sync_at  latest completed_at of a successful job, or null
--   last_failed_sync_at      latest completed_at of a failed job, or null
-- success_rate is worked out by the backend from the first two counts.
--
-- The index serves the newest-first job feed, which filters on restaurant_id
-- alone. The index from migration 019 has provider between the two columns, so
-- it cannot return that feed already ordered.
--
-- Access
-- ------
-- Supabase grants EXECUTE on new public functions to anon and authenticated by
-- name, so each role is revoked by name. The function runs as the caller.
--
-- Locking
-- -------
-- Building the index blocks writes to sync_jobs until it finishes, so a sync
-- recording its progress waits. Reads carry on. CONCURRENTLY is not available
-- because the runner applies each file in a transaction.
--
-- Deploy order
-- ------------
-- Apply before deploying the backend that calls the function. Nothing changes
-- for the old backend. The new backend without this migration still answers, but
-- every sync metric reads zero or null and the failed call is logged.
--
-- Rollback
-- --------
-- Deploy the previous backend first, then:
--   DROP FUNCTION IF EXISTS public.sync_metrics(uuid);
--   DROP INDEX IF EXISTS public.sync_jobs_restaurant_created_idx;
-- Put the drops in a new numbered migration. If they are run by hand, the
-- runner still lists 034 as applied and will not create them again.
--
-- Idempotent.

BEGIN;

CREATE INDEX IF NOT EXISTS sync_jobs_restaurant_created_idx
  ON public.sync_jobs (restaurant_id, created_at DESC);

-- An aggregate without GROUP BY always yields one row, so a restaurant with no
-- jobs gets zeros and nulls rather than nothing.
CREATE OR REPLACE FUNCTION public.sync_metrics(p_restaurant_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'total_syncs', count(*) FILTER (
      WHERE j.status IN ('success', 'failed', 'failed_permanently', 'skipped')),
    'successful_syncs', count(*) FILTER (WHERE j.status = 'success'),
    'failed_syncs', count(*) FILTER (WHERE j.status IN ('failed', 'failed_permanently')),
    'average_duration_ms', coalesce(
      floor(avg(j.duration_ms) FILTER (WHERE j.status = 'success') + 0.5), 0),
    'retry_count', coalesce(sum(j.retry_count), 0),
    'active_sync_count', count(*) FILTER (WHERE j.status = 'running'),
    'last_successful_sync_at', max(j.completed_at) FILTER (WHERE j.status = 'success'),
    'last_failed_sync_at', max(j.completed_at) FILTER (
      WHERE j.status IN ('failed', 'failed_permanently'))
  )
    FROM public.sync_jobs j
   WHERE j.restaurant_id = p_restaurant_id;
$$;

REVOKE ALL ON FUNCTION public.sync_metrics(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_metrics(uuid) TO service_role;

COMMIT;
