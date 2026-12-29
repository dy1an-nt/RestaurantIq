import { useEffect, useState } from 'react';
import { apiJson } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useRestaurant } from '../components/restaurant/RestaurantContext';

// ---------- types ----------------------------------------------------------

type SyncStatus =
  | 'connected'
  | 'syncing'
  | 'success'
  | 'failed'
  | 'disconnected'
  | 'token_expired';

interface ProviderHealth {
  provider: 'square' | 'doordash';
  connected: boolean;
  status: SyncStatus;
  last_success_at: string | null;
  last_attempted_at: string | null;
  last_error: string | null;
  retry_count: number;
  next_retry_at: string | null;
}

interface SchedulerInfo {
  is_leader: boolean;
  leader_instance_id: string | null;
  leader_acquired_at: string | null;
  last_tick_at: string | null;
  last_tick_jobs_processed: number;
  pending_retries: number;
}

interface MetricsSummary {
  total_syncs: number;
  successful_syncs: number;
  failed_syncs: number;
  success_rate: number;
  average_duration_ms: number;
  retry_count: number;
  active_sync_count: number;
  last_successful_sync_at: string | null;
  last_failed_sync_at: string | null;
}

interface RecentJob {
  id: string;
  provider: string;
  trigger: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  retry_count: number;
  last_error: string | null;
  next_retry_at: string | null;
  created_at: string;
}

interface SyncMetricsData {
  scheduler: SchedulerInfo;
  metrics: MetricsSummary;
  integrations: { square: ProviderHealth; doordash: ProviderHealth };
  recent_jobs: RecentJob[];
}

// ---------- helpers --------------------------------------------------------

const formatDuration = (ms: number | null): string => {
  if (ms === null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
};

const formatPercent = (ratio: number): string => `${Math.round(ratio * 100)}%`;

const STATUS_DISPLAY: Record<SyncStatus, { tone: 'green' | 'gray' | 'yellow' | 'red'; label: string }> = {
  success: { tone: 'green', label: 'Up to date' },
  connected: { tone: 'gray', label: 'Connected' },
  syncing: { tone: 'yellow', label: 'Syncing…' },
  failed: { tone: 'red', label: 'Sync failed' },
  token_expired: { tone: 'red', label: 'Reconnect required' },
  disconnected: { tone: 'gray', label: 'Disconnected' },
};

// job status → pill tone (open-ended strings from the API)
const jobStatusTone = (status: string): 'green' | 'gray' | 'yellow' | 'red' => {
  if (status === 'success' || status === 'completed') return 'green';
  if (status === 'running' || status === 'syncing' || status === 'pending_retry') return 'yellow';
  if (status === 'failed' || status === 'error' || status === 'failed_permanently') return 'red';
  return 'gray';
};

// ---------- shared UI primitives -------------------------------------------

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="bg-surface rounded-lg shadow-panel p-6 space-y-4">
    <h2 className="text-base font-semibold text-ink">{title}</h2>
    {children}
  </div>
);

const Pill = ({ tone, children }: { tone: 'green' | 'gray' | 'yellow' | 'red'; children: React.ReactNode }) => {
  const tones = {
    green: 'bg-pos-bg text-pos',
    gray: 'bg-navy-50 text-ink-2',
    yellow: 'bg-warn-bg text-warn',
    red: 'bg-neg-bg text-neg',
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
};

const StatTile = ({ label, value }: { label: string; value: string | number }) => (
  <div>
    <div className="text-sm text-ink-3">{label}</div>
    <div className="mt-1 text-2xl font-semibold tracking-[-0.02em] text-ink tnum">{value}</div>
  </div>
);

// ---------- section components ---------------------------------------------

const SchedulerSection = ({ scheduler }: { scheduler: SchedulerInfo }) => (
  <Card title="Scheduler Health">
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-3">
        <span className="text-ink-2 w-40 flex-shrink-0">Leader status</span>
        <Pill tone={scheduler.is_leader ? 'green' : 'gray'}>
          {scheduler.is_leader ? 'Leader' : 'Standby'}
        </Pill>
        {scheduler.leader_instance_id && (
          <span className="text-ink-3 text-xs font-mono truncate" title={scheduler.leader_instance_id}>
            {scheduler.leader_instance_id}
          </span>
        )}
      </div>
      {scheduler.leader_acquired_at && (
        <div className="flex items-center gap-3">
          <span className="text-ink-2 w-40 flex-shrink-0">Leader since</span>
          <span className="text-ink-2" title={scheduler.leader_acquired_at}>
            {relativeTime(scheduler.leader_acquired_at)}
          </span>
        </div>
      )}
      <div className="flex items-center gap-3">
        <span className="text-ink-2 w-40 flex-shrink-0">Last scheduler tick</span>
        <span className="text-ink-2" title={scheduler.last_tick_at ?? undefined}>
          {relativeTime(scheduler.last_tick_at)}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-ink-2 w-40 flex-shrink-0">Jobs (last tick)</span>
        <span className="text-ink-2">{scheduler.last_tick_jobs_processed}</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-ink-2 w-40 flex-shrink-0">Pending retries</span>
        <span className={scheduler.pending_retries > 0 ? 'text-warn font-semibold' : 'text-ink-2'}>
          {scheduler.pending_retries}
        </span>
      </div>
    </div>
  </Card>
);

const MetricsSection = ({ metrics }: { metrics: MetricsSummary }) => (
  <Card title="Metrics Overview">
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-6">
      <StatTile label="Total syncs" value={metrics.total_syncs} />
      <StatTile label="Successful" value={metrics.successful_syncs} />
      <StatTile label="Failed" value={metrics.failed_syncs} />
      <StatTile label="Success rate" value={formatPercent(metrics.success_rate)} />
      <StatTile label="Avg duration" value={formatDuration(metrics.average_duration_ms)} />
      <StatTile label="Active syncs" value={metrics.active_sync_count} />
      <StatTile label="Total retries" value={metrics.retry_count} />
    </div>
    <div className="border-t border-line-2 pt-4 grid grid-cols-1 sm:grid-cols-2 gap-x-12 gap-y-2 text-sm">
      <div className="flex justify-between text-ink-2">
        <span>Last successful sync</span>
        <span className="text-ink" title={metrics.last_successful_sync_at ?? undefined}>
          {relativeTime(metrics.last_successful_sync_at)}
        </span>
      </div>
      <div className="flex justify-between text-ink-2">
        <span>Last failed sync</span>
        <span className="text-ink" title={metrics.last_failed_sync_at ?? undefined}>
          {relativeTime(metrics.last_failed_sync_at)}
        </span>
      </div>
    </div>
  </Card>
);

const ProviderHealthRow = ({ health, providerLabel }: { health: ProviderHealth; providerLabel: string }) => {
  const display = STATUS_DISPLAY[health.status] ?? { tone: 'gray' as const, label: health.status };
  const showFailureDetails =
    (health.status === 'failed' || health.status === 'token_expired' || !!health.last_error);

  return (
    <div className="rounded-md bg-canvas p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-ink">{providerLabel}</span>
          <Pill tone={health.connected ? 'green' : 'gray'}>
            {health.connected ? 'Connected' : 'Not connected'}
          </Pill>
        </div>
        <Pill tone={display.tone}>{display.label}</Pill>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs text-ink-2">
        <div>
          <span className="text-ink-3">Last successful sync</span>
          <div className="text-ink-2 mt-0.5" title={health.last_success_at ?? undefined}>
            {relativeTime(health.last_success_at)}
          </div>
        </div>
        <div>
          <span className="text-ink-3">Last attempted</span>
          <div className="text-ink-2 mt-0.5" title={health.last_attempted_at ?? undefined}>
            {relativeTime(health.last_attempted_at)}
          </div>
        </div>
      </div>

      {showFailureDetails && (
        <div className="border-t border-line pt-3 space-y-2 text-xs">
          {health.last_error && (
            <div className="text-neg break-words">{health.last_error}</div>
          )}
          <div className="flex gap-4 text-ink-3">
            <span>Retries: <span className="text-ink-2 font-medium">{health.retry_count}</span></span>
            {health.next_retry_at && (
              <span>
                Next retry:{' '}
                <span className="text-ink-2 font-medium" title={health.next_retry_at}>
                  {relativeTime(health.next_retry_at)}
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const IntegrationHealthSection = ({
  integrations,
}: {
  integrations: { square: ProviderHealth; doordash: ProviderHealth };
}) => (
  <Card title="Integration Health">
    <div className="space-y-3">
      <ProviderHealthRow health={integrations.square} providerLabel="Square" />
      <ProviderHealthRow health={integrations.doordash} providerLabel="DoorDash" />
    </div>
  </Card>
);

const RecentJobsSection = ({ jobs }: { jobs: RecentJob[] }) => (
  <Card title="Recent Jobs">
    {jobs.length === 0 ? (
      <p className="text-sm text-ink-3">No jobs recorded yet.</p>
    ) : (
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead>
            <tr className="text-[13px] text-ink-2 border-b border-line whitespace-nowrap">
              <th className="text-left py-2 pr-4 font-medium">Provider</th>
              <th className="text-left py-2 pr-4 font-medium">Trigger</th>
              <th className="text-left py-2 pr-4 font-medium">Status</th>
              <th className="text-left py-2 pr-4 font-medium">Started</th>
              <th className="text-left py-2 pr-4 font-medium">Duration</th>
              <th className="text-left py-2 pr-4 font-medium">Retries</th>
              <th className="text-left py-2 font-medium">Error</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line whitespace-nowrap">
            {jobs.map((job) => (
              <tr key={job.id} className="hover:bg-canvas transition-colors">
                <td className="py-2 pr-4 font-medium text-ink capitalize">{job.provider}</td>
                <td className="py-2 pr-4 text-ink-2 capitalize">{job.trigger}</td>
                <td className="py-2.5 pr-4">
                  <Pill tone={jobStatusTone(job.status)}>{job.status.replace(/_/g, ' ')}</Pill>
                </td>
                <td className="py-2 pr-4 text-ink-2" title={job.started_at ?? undefined}>
                  {relativeTime(job.started_at)}
                </td>
                <td className="py-2 pr-4 text-ink-2">{formatDuration(job.duration_ms)}</td>
                <td className="py-2 pr-4 text-ink-2">{job.retry_count}</td>
                <td className="py-2 text-neg text-xs max-w-xs truncate" title={job.last_error ?? undefined}>
                  {job.last_error ?? <span className="text-navy-200">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Card>
);

// ---------- page -----------------------------------------------------------

const SyncHealth = () => {
  const { restaurant } = useRestaurant();
  const [data, setData] = useState<SyncMetricsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Initial load, then a 30s poll so background (scheduled) syncs surface
  // without a reload. Both go through one loader guarded by a single cancelled
  // flag, so a response for the previously selected restaurant cannot land in
  // state after the user switched.
  useEffect(() => {
    if (!restaurant) return;
    let cancelled = false;

    const load = async (isInitial: boolean) => {
      if (isInitial) setLoading(true);
      try {
        const metrics = await apiJson<SyncMetricsData>('/api/integrations/sync-metrics');
        if (cancelled) return;
        setData(metrics);
        setError(null);
      } catch (err: unknown) {
        if (cancelled) return;
        // Only the initial load surfaces an error. A failed poll leaves the
        // prior data on screen rather than blanking a working dashboard.
        if (isInitial) {
          setError(err instanceof Error ? err.message : 'Failed to load sync metrics');
        }
      } finally {
        if (!cancelled && isInitial) setLoading(false);
      }
    };

    void load(true);
    const id = setInterval(() => void load(false), 30_000);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [restaurant]);

  if (loading) {
    return <div className="p-8 text-sm text-ink-3">Loading…</div>;
  }

  if (error) {
    return (
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Sync Health</h1>
          <p className="mt-1 text-sm text-ink-3">Real-time visibility into integration sync jobs and scheduler state.</p>
        </div>
        <div className="bg-neg-bg border border-neg/30 rounded-md p-6 text-sm text-neg">
          {error}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Sync Health</h1>
        </div>
        <div className="p-8 text-sm text-ink-3">No sync data available yet.</div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Sync Health</h1>
          <p className="mt-1 text-sm text-ink-3">Real-time visibility into integration sync jobs and scheduler state. Auto-refreshes every 30s.</p>
        </div>
      </div>

      <SchedulerSection scheduler={data.scheduler} />
      <MetricsSection metrics={data.metrics} />
      <IntegrationHealthSection integrations={data.integrations} />
      <RecentJobsSection jobs={data.recent_jobs} />
    </div>
  );
};

export default SyncHealth;
