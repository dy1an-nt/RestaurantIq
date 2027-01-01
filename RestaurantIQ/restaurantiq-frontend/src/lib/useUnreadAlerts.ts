import { useEffect, useState } from 'react';
import { apiJson } from './api';
import { useAuth } from '../components/auth/AuthContext';
import { useTabReturns } from './useTabReturns';

interface AlertRow {
  is_read: boolean;
}

/**
 * Returns the count of unread alerts for the signed-in user, used to drive the
 * sidebar "Alerts" badge and the topbar bell pip. Peripheral UI — failures are
 * swallowed and simply leave the count at 0.
 */
export function useUnreadAlerts(): number {
  const { session } = useAuth();
  const tabReturns = useTabReturns();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!session) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const alerts = await apiJson<AlertRow[] | null>('/api/alerts', { signal: controller.signal });
        if (cancelled || !alerts) return;
        setCount(alerts.filter((a) => !a.is_read).length);
      } catch {
        // peripheral UI — ignore
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [session, tabReturns]);

  return count;
}
