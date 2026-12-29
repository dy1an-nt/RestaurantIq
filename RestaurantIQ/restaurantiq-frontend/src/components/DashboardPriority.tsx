import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '../lib/api';
import { useAuth } from './auth/AuthContext';
import Icon from './Icons';

// ─── Types ────────────────────────────────────────────────────────────────────

interface Alert {
  id: string;
  menu_item_id: string | null;
  type: 'no_sales' | 'trending_down' | 'new_top_performer' | 'unusual_spike' | 'traffic_drop';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

// ─── Mapping: alert → priority + investigate action ─────────────────────────────
// The dashboard strip answers "what needs attention today?" from the cheap,
// real-time alerts feed rather than re-calling the rate-limited AI endpoint on
// every dashboard load. Each alert type points at the page that explains it.

const SEVERITY_RANK: Record<Alert['severity'], number> = { critical: 0, warning: 1, info: 2 };

// The orange dot is reserved for the urgent end; good news gets the green one.
const SEVERITY_DOT: Record<Alert['severity'], { cls: string; label: string }> = {
  critical: { cls: 'bg-accent', label: 'High priority' },
  warning: { cls: 'bg-accent', label: 'Medium priority' },
  info: { cls: 'bg-pos', label: 'Good news' },
};

const ACTION_BY_TYPE: Record<Alert['type'], { label: string; to: string }> = {
  no_sales:          { label: 'See Analytics',  to: '/analytics' },
  trending_down:     { label: 'See Analytics',  to: '/analytics' },
  traffic_drop:      { label: 'Open Forecast',  to: '/advisor' },
  unusual_spike:     { label: 'See Analytics',  to: '/analytics' },
  new_top_performer: { label: 'Promote It',     to: '/marketing' },
};

// ─── Component ──────────────────────────────────────────────────────────────────

/**
 * "Needs attention today" strip for the top of the dashboard.
 * Surfaces the single most urgent unread alert with a one-click way to
 * investigate it, plus a calm "all clear" state when nothing is pending.
 * Peripheral UI: any fetch failure simply renders nothing.
 */
const DashboardPriority = () => {
  const { session } = useAuth();
  const [top, setTop] = useState<Alert | null | undefined>(undefined); // undefined = loading
  const [failed, setFailed] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const alerts = await apiJson<Alert[] | null>('/api/alerts', { signal: controller.signal });
        if (cancelled) return;
        if (!alerts) { setTop(null); return; }

        const unread = alerts.filter((a) => !a.is_read);
        setUnreadCount(unread.length);

        // Most urgent first: severity, then most recent.
        const ranked = [...unread].sort((a, b) => {
          const s = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
          return s !== 0 ? s : b.created_at.localeCompare(a.created_at);
        });
        setTop(ranked[0] ?? null);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true); // peripheral — fail quietly
      }
    })();

    return () => { cancelled = true; controller.abort(); };
  }, [session]);

  // Never claim "all clear" when we could not check.
  if (failed) return null;

  // Loading — reserve space to avoid layout shift.
  if (top === undefined) {
    return <div className="h-[72px] bg-surface rounded-lg shadow-panel animate-pulse" />;
  }

  // All clear — calm, positive state.
  if (top === null) {
    return (
      <div className="flex items-center gap-3 bg-surface rounded-lg shadow-panel px-6 py-4">
        <Icon name="check" size={16} className="text-pos flex-shrink-0" />
        <div>
          <p className="text-sm font-medium text-ink">All clear today</p>
          <p className="text-[13px] text-ink-3">No alerts need your attention right now.</p>
        </div>
      </div>
    );
  }

  // Fall back to the warning style for severities this build doesn't know yet —
  // a new severity added by migration must not crash the dashboard render.
  const dot = SEVERITY_DOT[top.severity] ?? SEVERITY_DOT.warning;
  const action = ACTION_BY_TYPE[top.type] ?? { label: 'View Alerts', to: '/alerts' };

  return (
    <section
      aria-label="Needs attention today"
      className="flex flex-col sm:flex-row sm:items-center gap-4 bg-surface rounded-lg shadow-panel p-4 sm:p-6"
    >
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <div className="min-w-0">
          <p className="mb-1 flex items-center gap-2 text-[13px] font-medium text-ink-2">
            <span aria-hidden="true" className={`w-2 h-2 rounded-full flex-shrink-0 ${dot.cls}`} />
            {dot.label}
          </p>
          <p className="text-base font-semibold text-ink leading-snug">{top.title}</p>
          <p className="mt-1 text-sm text-ink-2 leading-snug">{top.message}</p>
        </div>
      </div>
      <div className="flex items-center gap-4 flex-shrink-0">
        {unreadCount > 1 && (
          <Link to="/alerts" className="order-last sm:order-first text-[13px] font-medium text-ink-2 hover:text-navy-700 whitespace-nowrap">
            {unreadCount - 1} more alert{unreadCount - 1 === 1 ? '' : 's'}
          </Link>
        )}
        <Link
          to={action.to}
          className="inline-flex items-center h-10 px-4 rounded-md bg-navy-50 text-navy-700 text-sm font-medium hover:bg-navy-100 transition-colors whitespace-nowrap"
        >
          {action.label}
        </Link>
      </div>
    </section>
  );
};

export default DashboardPriority;
