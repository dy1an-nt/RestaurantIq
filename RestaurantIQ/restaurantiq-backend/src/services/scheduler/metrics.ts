/**
 * Sync metrics aggregator.
 *
 * Aggregates data from sync_jobs for a single restaurant. Called by the
 * sync-metrics API route — all results are scoped to the calling user's
 * restaurant (tenant safety enforced at the route layer, not here).
 *
 * All counts are integers. success_rate is a float 0..1 (the only float in
 * the entire codebase — it is a ratio, not money, so the cents rule does not
 * apply). average_duration_ms is an integer (rounded).
 */

import { supabase } from '../../db';
import { SyncJob } from './syncJobs';
import { Provider } from '../syncScheduler';

export interface SyncMetrics {
  total_syncs: number;
  successful_syncs: number;
  failed_syncs: number;
  /** Ratio 0..1 (not a cent — this is the one sanctioned float in the system). */
  success_rate: number;
  average_duration_ms: number;
  retry_count: number;
  active_sync_count: number;
  last_successful_sync_at: string | null;
  last_failed_sync_at: string | null;
}

export interface ProviderRetryInfo {
  retry_count: number;
  next_retry_at: string | null;
}

/** What the sync_metrics SQL function returns. */
type SyncTotals = Omit<SyncMetrics, 'success_rate'>;

const NO_METRICS: SyncMetrics = {
  total_syncs: 0,
  successful_syncs: 0,
  failed_syncs: 0,
  success_rate: 0,
  average_duration_ms: 0,
  retry_count: 0,
  active_sync_count: 0,
  last_successful_sync_at: null,
  last_failed_sync_at: null,
};

/**
 * Compute aggregate sync metrics for a restaurant from the sync_jobs table.
 * Returns sensible zero-value defaults if the restaurant has no jobs yet.
 *
 * The sums are done in SQL (migration 034) because the history passes the
 * per-response row cap within weeks, and reading a capped part of it gives
 * wrong counts with no error.
 */
export const getRestaurantSyncMetrics = async (
  restaurantId: string,
): Promise<SyncMetrics> => {
  const { data, error } = await supabase.rpc('sync_metrics', {
    p_restaurant_id: restaurantId,
  });

  if (error) {
    console.error('[metrics] getRestaurantSyncMetrics failed:', error.message);
    return { ...NO_METRICS };
  }

  const totals = data as SyncTotals;
  return {
    ...totals,
    success_rate:
      totals.total_syncs > 0 ? totals.successful_syncs / totals.total_syncs : 0,
  };
};

/**
 * Fetch the most recent N sync jobs for a restaurant (up to 20), ordered
 * newest-first. Used to populate the recent_jobs feed in sync-metrics.
 */
export const getRecentJobs = async (
  restaurantId: string,
  limit = 20,
): Promise<SyncJob[]> => {
  const { data, error } = await supabase
    .from('sync_jobs')
    .select('*')
    .eq('restaurant_id', restaurantId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('[metrics] getRecentJobs failed:', error.message);
    return [];
  }
  return (data ?? []) as SyncJob[];
};

/**
 * Per-provider retry stats for a restaurant (used in the integrations section
 * of the sync-metrics response to give the frontend a per-provider retry_count
 * and next_retry_at).
 */
export const getProviderRetryInfo = async (
  restaurantId: string,
  provider: Provider,
): Promise<ProviderRetryInfo> => {
  // The most recent pending_retry row for this provider gives us the
  // current retry_count + next_retry_at.
  const { data, error } = await supabase
    .from('sync_jobs')
    .select('retry_count, next_retry_at')
    .eq('restaurant_id', restaurantId)
    .eq('provider', provider)
    .eq('status', 'pending_retry')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error('[metrics] getProviderRetryInfo failed:', error.message);
    return { retry_count: 0, next_retry_at: null };
  }
  if (!data) return { retry_count: 0, next_retry_at: null };
  return {
    retry_count: (data as any).retry_count ?? 0,
    next_retry_at: (data as any).next_retry_at ?? null,
  };
};
