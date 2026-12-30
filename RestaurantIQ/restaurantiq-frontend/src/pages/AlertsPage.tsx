import { useEffect, useState } from 'react';
import { apiJson } from '../lib/api';
import { useAuth } from '../components/auth/AuthContext';
import { DEMO_READ_ONLY } from '../lib/demo';
import { useRestaurant } from '../components/restaurant/RestaurantContext';

// ─── Types ─────────────────────────────────────────────────────────────────────

interface Alert {
  id: string;
  restaurant_id: string;
  menu_item_id: string | null;
  type: 'no_sales' | 'trending_down' | 'new_top_performer' | 'unusual_spike' | 'traffic_drop';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  is_read: boolean;
  created_at: string;
}

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'empty' }
  | { status: 'data'; alerts: Alert[] };

// ─── Helpers ───────────────────────────────────────────────────────────────────

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

// ─── Severity ──────────────────────────────────────────────────────────────────

// Good news carries no severity label; the type tag already says it.
const SEVERITY_LABEL: Record<Alert['severity'], string | null> = {
  info: null,
  warning: 'Medium priority',
  critical: 'High priority',
};

// ─── Type badge ────────────────────────────────────────────────────────────────

interface TypeBadgeStyle {
  classes: string;
  label: string;
}

const TYPE_BADGE: Record<Alert['type'], TypeBadgeStyle> = {
  no_sales: { classes: 'bg-neg-bg text-neg', label: 'No Sales' },
  trending_down: { classes: 'bg-warn-bg text-warn', label: 'Trending Down' },
  new_top_performer: { classes: 'bg-pos-bg text-pos', label: 'New Top Performer' },
  unusual_spike: { classes: 'bg-navy-100 text-navy-700', label: 'Unusual Spike' },
  traffic_drop: { classes: 'bg-warn-bg text-warn', label: 'Traffic Drop' },
};

// ─── Sub-components ────────────────────────────────────────────────────────────

const SkeletonRow = () => (
  <div className="bg-surface rounded-lg shadow-panel p-4 space-y-2 animate-pulse">
    <div className="flex items-center justify-between">
      <div className="h-4 w-32 bg-line rounded" />
      <div className="h-4 w-16 bg-line rounded" />
    </div>
    <div className="h-5 w-2/3 bg-line rounded" />
    <div className="h-4 w-full bg-line rounded" />
    <div className="h-4 w-5/6 bg-line rounded" />
  </div>
);

interface AlertCardProps {
  alert: Alert;
  onMarkRead: (id: string) => void;
}

const AlertCard = ({ alert, onMarkRead }: AlertCardProps) => {
  const badge = TYPE_BADGE[alert.type];
  const severityLabel = SEVERITY_LABEL[alert.severity];

  return (
    <div className="bg-surface rounded-lg shadow-panel p-4 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-3">
          <span className={`px-2 py-0.5 rounded-sm text-xs font-medium ${badge.classes}`}>{badge.label}</span>
          {!alert.is_read && (
            <span className="flex items-center gap-1.5 font-medium text-ink">
              <span aria-hidden="true" className="w-2 h-2 rounded-full bg-accent" />
              Unread
            </span>
          )}
          {severityLabel && <span>{severityLabel}</span>}
          <span>{relativeTime(alert.created_at)}</span>
        </div>
        {!alert.is_read && (
          <button
            onClick={() => onMarkRead(alert.id)}
            className="px-2 py-1 bg-white border border-line text-ink-2 text-xs font-medium rounded-md hover:bg-canvas transition-colors flex-shrink-0"
          >
            Mark read
          </button>
        )}
      </div>
      <p className={`mt-2 text-base text-ink ${alert.is_read ? 'font-medium' : 'font-semibold'}`}>{alert.title}</p>
      <p className="mt-1 text-sm text-ink-2 leading-relaxed">{alert.message}</p>
    </div>
  );
};

// ─── Main component ────────────────────────────────────────────────────────────

const AlertsPage = () => {
  const { session, isDemo } = useAuth();
  const { restaurant } = useRestaurant();
  const [pageState, setPageState] = useState<PageState>({ status: 'loading' });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isMarkingAll, setIsMarkingAll] = useState(false);

  useEffect(() => {
    if (!session) {
      setPageState({ status: 'error', message: 'Not authenticated. Please sign in again.' });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setPageState({ status: 'loading' });
    setErrorMsg(null);

    (async () => {
      try {
        const alerts = await apiJson<Alert[] | null>('/api/alerts', {
          signal: controller.signal,
        });

        if (cancelled) return;

        if (!alerts || alerts.length === 0) {
          setPageState({ status: 'empty' });
          return;
        }

        setPageState({ status: 'data', alerts });
      } catch (err: unknown) {
        if (cancelled) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setPageState({
          status: 'error',
          message: err instanceof Error ? err.message : 'An unexpected error occurred.',
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [session]);

  const handleMarkRead = async (id: string) => {
    if (!session || isMarkingAll) return;

    // Save prior state for rollback
    const priorState = pageState;

    // Optimistic update
    setPageState((prev) => {
      if (prev.status !== 'data') return prev;
      return {
        ...prev,
        alerts: prev.alerts.map((a) => (a.id === id ? { ...a, is_read: true } : a)),
      };
    });

    try {
      await apiJson(`/api/alerts/${id}/read`, { method: 'POST' });
    } catch {
      setPageState(priorState);
      setErrorMsg(isDemo ? DEMO_READ_ONLY : 'Failed to mark alert as read. Please try again.');
    }
  };

  const handleMarkAllRead = async () => {
    if (!session || isMarkingAll) return;

    setIsMarkingAll(true);

    // Save prior state for rollback
    const priorState = pageState;

    // Optimistic update
    setPageState((prev) => {
      if (prev.status !== 'data') return prev;
      return {
        ...prev,
        alerts: prev.alerts.map((a) => ({ ...a, is_read: true })),
      };
    });

    try {
      await apiJson('/api/alerts/read-all', { method: 'POST' });
    } catch {
      setPageState(priorState);
      setErrorMsg(isDemo ? DEMO_READ_ONLY : 'Failed to mark all alerts as read. Please try again.');
    } finally {
      setIsMarkingAll(false);
    }
  };

  const hasUnread =
    pageState.status === 'data' && pageState.alerts.some((a) => !a.is_read);

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Alerts</h1>
          <p className="mt-1 text-sm text-ink-3">
            {restaurant ? `${restaurant.name} · ` : ''}Menu performance notifications
          </p>
        </div>
        {hasUnread && (
          <button
            onClick={handleMarkAllRead}
            disabled={isMarkingAll}
            className="flex-shrink-0 px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 transition-colors disabled:opacity-50"
          >
            {isMarkingAll ? 'Marking…' : 'Mark all read'}
          </button>
        )}
      </div>

      {/* Inline error banner for mutation failures */}
      {errorMsg && (
        <div className="flex items-center justify-between bg-neg-bg border border-neg/30 px-4 py-3 rounded-md">
          <p className="text-sm text-neg">{errorMsg}</p>
          <button
            onClick={() => setErrorMsg(null)}
            className="text-neg hover:text-ink text-xs ml-4"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Loading state */}
      {pageState.status === 'loading' && (
        <div className="space-y-3">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      )}

      {/* Error state */}
      {pageState.status === 'error' && (
        <div className="bg-surface rounded-lg shadow-panel p-8 text-center space-y-2">
          <p className="text-sm font-medium text-neg">{pageState.message}</p>
        </div>
      )}

      {/* Empty state */}
      {pageState.status === 'empty' && (
        <div className="bg-surface rounded-lg shadow-panel p-8 text-center space-y-2">
          <p className="text-base font-semibold text-ink-2">No alerts</p>
          <p className="text-sm text-ink-3">
            You are all caught up. Alerts will appear here when your menu data has something worth
            flagging.
          </p>
        </div>
      )}

      {/* Data state */}
      {pageState.status === 'data' && (
        <div className="space-y-3">
          {pageState.alerts.map((alert) => (
            <AlertCard key={alert.id} alert={alert} onMarkRead={handleMarkRead} />
          ))}
        </div>
      )}
    </div>
  );
};

export default AlertsPage;
