import { useState, useEffect } from 'react';
import { useAuth } from '../components/auth/AuthContext';
import { getForecast, refreshForecast, ForecastResult } from '../lib/advisorApi';
import ForecastTable from '../components/advisor/ForecastTable';
import NarrativePanel from '../components/advisor/NarrativePanel';
import InsufficientHistoryList from '../components/advisor/InsufficientHistoryList';
import Icon from '../components/Icons';

function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function isStale(iso: string) {
  return Date.now() - new Date(iso).getTime() > 48 * 60 * 60 * 1000;
}

export default function Advisor() {
  const { session } = useAuth();
  const [forecast, setForecast] = useState<ForecastResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    getForecast()
      .then((f) => { if (!cancelled) { setForecast(f); setLoading(false); } })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load forecast');
          setLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, [session]);

  async function handleRefresh() {
    if (!session) return;
    setRefreshing(true);
    setError(null);
    try {
      const f = await refreshForecast();
      setForecast(f);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to generate forecast');
    } finally {
      setRefreshing(false);
    }
  }

  const hasData = forecast && forecast.items.length > 0;
  const stale = forecast?.generated_at && isStale(forecast.generated_at);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Demand Forecast</h1>
          <p className="mt-1 text-sm text-ink-3">
            Projected demand for the next 7 days to guide purchasing
            {forecast?.generated_at && <> · Last updated {relativeTime(forecast.generated_at)}</>}
          </p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center justify-center gap-2 flex-shrink-0 px-4 py-2 rounded-md bg-navy-700 text-white text-sm font-medium hover:bg-navy-800 disabled:opacity-60 transition-colors"
        >
          {refreshing ? (
            <>
              <Icon name="sync" size={16} className="animate-spin" />
              Generating…
            </>
          ) : (
            <>
              <Icon name="sync" size={16} />
              Refresh forecast
            </>
          )}
        </button>
      </div>

      {stale && (
        <div className="flex items-center gap-2 px-4 py-3 rounded-md bg-warn-bg border border-warn/30 text-sm text-warn">
          <Icon name="attention" size={16} />
          Data may be out of date. Sync your POS to refresh
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-md bg-neg-bg border border-neg/30 text-sm text-neg">{error}</div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-ink-3">Loading…</div>
      ) : !hasData ? (
        <div className="px-6 py-16 flex flex-col items-center justify-center text-center bg-surface rounded-lg shadow-panel">
          <Icon name="advisor" size={24} className="text-navy-200 mb-3" />
          <p className="text-base text-ink font-semibold mb-1">No forecast yet</p>
          <p className="text-sm text-ink-3 max-w-sm">
            Click Refresh to generate your first purchasing plan. You need at least 14 days of sales history.
          </p>
        </div>
      ) : (
        <>
          <NarrativePanel narrative={forecast!.narrative} isLoading={refreshing} />
          <ForecastTable items={forecast!.items} />
          <InsufficientHistoryList items={forecast!.insufficient_history_items ?? []} />
        </>
      )}
    </div>
  );
}
