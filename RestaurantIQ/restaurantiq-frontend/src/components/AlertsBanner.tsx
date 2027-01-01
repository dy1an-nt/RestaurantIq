import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { apiJson } from '../lib/api';
import { useAuth } from './auth/AuthContext';
import { DEMO_READ_ONLY } from '../lib/demo';
import { useTabReturns } from '../lib/useTabReturns';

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

// ─── Helpers ───────────────────────────────────────────────────────────────────

function fireNotification(count: number): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (sessionStorage.getItem('riq_alerts_notified')) return;

  const body =
    count === 1 ? '1 new operational alert' : `${count} new operational alerts`;
  const notification = new Notification('RestaurantIQ Alerts', { body });
  sessionStorage.setItem('riq_alerts_notified', '1');
  setTimeout(() => notification.close(), 5000);
}

async function maybeNotify(count: number): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (count === 0) return;

  if (Notification.permission === 'granted') {
    fireNotification(count);
  } else if (Notification.permission === 'default') {
    const result = await Notification.requestPermission();
    if (result === 'granted') {
      fireNotification(count);
    }
  }
  // 'denied' → do nothing
}

// ─── Component ─────────────────────────────────────────────────────────────────

const AlertsBanner = () => {
  const { session, isDemo } = useAuth();
  const navigate = useNavigate();
  const tabReturns = useTabReturns();
  const { pathname } = useLocation();
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [dismissed, setDismissed] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [dismissError, setDismissError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;

    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const alerts = await apiJson<Alert[] | null>('/api/alerts', {
          signal: controller.signal,
        });

        if (cancelled || !alerts) return;

        const count = alerts.filter((a) => !a.is_read).length;
        setUnreadCount(count);

        // Browser push notification, for signed-in owners. Asking a demo
        // visitor for notification permission would only get in the way.
        if (!isDemo) await maybeNotify(count);
      } catch (err: unknown) {
        if (cancelled) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        // Silently do nothing — banner is peripheral UI
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [session, isDemo, tabReturns]);

  const handleDismissAll = async () => {
    if (!session || isDismissing) return;

    // Save prior state for rollback
    const priorDismissed = dismissed;
    const priorCount = unreadCount;

    // Optimistic update — hide the banner immediately
    setIsDismissing(true);
    setDismissError(null);
    setDismissed(true);
    setUnreadCount(0);

    try {
      await apiJson('/api/alerts/read-all', { method: 'POST' });
    } catch {
      // Server or network failure: roll back the optimistic update.
      setDismissed(priorDismissed);
      setUnreadCount(priorCount);
      setDismissError(isDemo ? DEMO_READ_ONLY : 'Failed to dismiss alerts. Please try again.');
    } finally {
      setIsDismissing(false);
    }
  };

  // The dashboard leads with the top alert and the alerts page lists them all,
  // so the banner would repeat either one. Checked after the effect above so
  // browser notifications still fire.
  if (pathname === '/' || pathname === '/alerts' || dismissed || unreadCount === 0) return null;

  return (
    <div className="mb-6 bg-surface shadow-panel px-4 py-3 rounded-lg">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <span className="flex items-center gap-3 text-sm font-medium text-ink">
          <span className="w-2.5 h-2.5 rounded-full bg-accent flex-shrink-0" aria-hidden="true" />
          You have {unreadCount} unread alert{unreadCount !== 1 ? 's' : ''}
        </span>
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={() => navigate('/alerts')}
            className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 transition-colors"
          >
            View alerts
          </button>
          <button
            onClick={handleDismissAll}
            disabled={isDismissing}
            className="px-4 py-2 bg-navy-50 text-navy-700 text-sm font-medium rounded-md hover:bg-navy-100 transition-colors disabled:opacity-50"
          >
            {isDismissing ? 'Dismissing…' : 'Dismiss all'}
          </button>
        </div>
      </div>
      {dismissError && (
        <p className="mt-2 text-xs text-neg">{dismissError}</p>
      )}
    </div>
  );
};

export default AlertsBanner;
