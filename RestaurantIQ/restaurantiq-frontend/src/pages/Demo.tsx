import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Logo from '../components/Logo';
import { useAuth } from '../components/auth/AuthContext';
import { apiUrl } from '../lib/api';
import { DEMO_SESSION } from '../lib/demo';

const RETRY_MS = 3_000;
const GIVE_UP_MS = 90_000;
const SLOW_MS = 3_000;

type Status = 'opening' | 'waking' | 'off' | 'failed';

const MESSAGES: Record<Status, string> = {
  opening: 'Opening the demo restaurant…',
  waking: 'Waking the server. It sleeps when nobody is using it, so this can take up to a minute.',
  off: 'The demo is turned off right now.',
  failed: "We couldn't reach the server. It may still be starting up.",
};

/**
 * Entry point for the demo, and the link to share. It waits until the backend
 * can serve the sample restaurant before going in, because a sleeping server
 * would otherwise greet a visitor with an error page.
 */
const Demo = () => {
  const { startDemo } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<Status>('opening');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const startedAt = Date.now();
    setStatus('opening');
    const slowTimer = setTimeout(() => setStatus('waking'), SLOW_MS);
    const giveUpTimer = setTimeout(() => {
      controller.abort();
      setStatus('failed');
    }, GIVE_UP_MS);

    (async () => {
      while (!signal.aborted && Date.now() - startedAt < GIVE_UP_MS) {
        try {
          const res = await fetch(apiUrl('/api/restaurant/me'), {
            headers: { Authorization: `Bearer ${DEMO_SESSION.access_token}` },
            signal,
          });
          if (signal.aborted) return;
          if (res.ok) {
            startDemo();
            navigate('/', { replace: true });
            return;
          }
          if (res.status === 401) {
            clearTimeout(slowTimer);
            clearTimeout(giveUpTimer);
            setStatus('off');
            return;
          }
          // 404: the server is up and still creating the sample restaurant.
        } catch {
          // Network failure while the server starts. Try again below.
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      }
    })();

    return () => {
      controller.abort();
      clearTimeout(slowTimer);
      clearTimeout(giveUpTimer);
    };
  }, [attempt, navigate, startDemo]);

  const stopped = status === 'off' || status === 'failed';

  return (
    <main className="min-h-screen bg-canvas flex items-center justify-center p-6 text-ink">
      <div className="w-full max-w-[380px]">
        <div className="flex items-center gap-3 mb-8">
          <Logo size={28} on="light" />
          <span className="text-[19px] font-semibold tracking-[-0.03em]">RestaurantIQ</span>
        </div>
        <h1 className="text-2xl font-semibold tracking-[-0.02em]">Demo restaurant</h1>
        <p className="mt-2 text-sm leading-relaxed text-ink-2" role="status">{MESSAGES[status]}</p>
        {!stopped && (
          <div className="mt-6 h-1 rounded-sm bg-navy-100 overflow-hidden" aria-hidden="true">
            <div className="h-full w-1/3 bg-navy-700 animate-pulse" />
          </div>
        )}
        {stopped && (
          <div className="mt-6 flex items-center gap-4 text-sm font-medium">
            {status === 'failed' && (
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="px-4 py-2 rounded-md bg-navy-700 text-white hover:bg-navy-800 transition-colors"
              >
                Try again
              </button>
            )}
            <Link to="/" className="text-navy-700 hover:underline">Back to the home page</Link>
          </div>
        )}
      </div>
    </main>
  );
};

export default Demo;
