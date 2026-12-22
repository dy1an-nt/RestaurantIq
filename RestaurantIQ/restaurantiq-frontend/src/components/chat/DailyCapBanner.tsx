import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { getChatUsage, ChatUsage } from '../../lib/chatApi';

export default function DailyCapBanner() {
  const { session } = useAuth();
  const [usage, setUsage] = useState<ChatUsage | null>(null);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    getChatUsage().then((u) => { if (!cancelled) setUsage(u); }).catch(() => {});
    return () => { cancelled = true; };
  }, [session]);

  if (!usage) return null;

  const { messages_today, daily_cap } = usage;
  const pct = messages_today / daily_cap;

  if (pct >= 1) {
    return (
      <div className="mx-4 mt-2 px-3 py-2 rounded-lg bg-neg-bg border border-neg/30 text-xs text-neg font-medium">
        Daily limit reached — resets at midnight UTC
      </div>
    );
  }

  if (pct >= 0.8) {
    return (
      <div className="mx-4 mt-2 px-3 py-2 rounded-lg bg-warn-bg border border-warn/30 text-xs text-warn">
        {messages_today} of {daily_cap} messages used today
      </div>
    );
  }

  return (
    <p className="mx-4 mt-2 text-xs text-ink-3">
      {messages_today} of {daily_cap} messages used today
    </p>
  );
}
