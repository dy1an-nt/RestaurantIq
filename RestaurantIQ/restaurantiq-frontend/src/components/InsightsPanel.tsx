import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '../lib/api';
import { useAuth } from './auth/AuthContext';
import { useRestaurant } from './restaurant/RestaurantContext';
import Icon from './Icons';

// ─── Types ────────────────────────────────────────────────────────────────────

type InsightCategory =
  | 'staffing'
  | 'peak_hours'
  | 'slow_days'
  | 'sales_anomaly'
  | 'menu_performance'
  | 'operational'
  | 'customer_behavior';

type Priority = 'high' | 'medium' | 'low';
type InsightLink = 'analytics' | 'forecast' | 'margins' | 'menu' | 'alerts';
type InsightStatus = 'active' | 'completed' | 'dismissed';

interface Insight {
  // Persisted insights carry an id + lifecycle fields; the
  // non-persisted "not enough data yet" fallback does not, so all are optional
  // and cards without an id simply don't get workflow buttons.
  id?: string;
  category: InsightCategory;
  priority: Priority;
  title: string;
  explanation: string;
  metric: string;
  impact: string;
  action: string;
  link: InsightLink;
  status?: string;
  first_seen_at?: string;
  last_seen_at?: string;
  resolved_at?: string | null;
}

interface InsightsMeta {
  generatedAt: string;
  periodDays: number;
  rangeStart: string;
  rangeEnd: string;
  daysWithData: number;
  itemsAnalyzed: number;
  ordersAnalyzed: number;
  confidence: 'high' | 'medium' | 'low';
  source: string;
}

interface InsightsResult {
  insights: Insight[];
  meta?: InsightsMeta | null;
}

type FetchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'empty'; meta?: InsightsMeta | null }
  | { status: 'data'; insights: Insight[]; meta?: InsightsMeta | null };

// ─── Priority config ──────────────────────────────────────────────────────────

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };

const PRIORITY_CONFIG: Record<Priority, { label: string; chip: string }> = {
  high:   { label: 'High priority',   chip: 'bg-neg-bg text-neg' },
  medium: { label: 'Medium priority', chip: 'bg-warn-bg text-warn' },
  low:    { label: 'Low priority',    chip: 'bg-navy-50 text-navy-700' },
};

// ─── Link config ──────────────────────────────────────────────────────────────
// Each insight points at exactly one real route so the owner can investigate it
// in one click. Keep the enum in sync with the backend InsightLink.

const LINK_CONFIG: Record<InsightLink, { label: string; to: string }> = {
  analytics: { label: 'See Analytics',         to: '/analytics' },
  forecast:  { label: 'Open Forecast',         to: '/advisor' },
  margins:   { label: 'Review Margins',        to: '/margins' },
  menu:      { label: 'View Menu Performance', to: '/' },
  alerts:    { label: 'View Alerts',           to: '/alerts' },
};

function getLinkConfig(link: string): { label: string; to: string } {
  return LINK_CONFIG[link as InsightLink] ?? LINK_CONFIG.menu;
}

// ─── Category config ──────────────────────────────────────────────────────────

interface CategoryConfig {
  label: string;
  icon: React.ReactNode;
}

const CATEGORY_CONFIG: Record<InsightCategory, CategoryConfig> = {
  staffing:          { label: 'Staffing',         icon: <Icon name="store"     size={16} /> },
  peak_hours:        { label: 'Peak Hours',        icon: <Icon name="analytics" size={16} /> },
  slow_days:         { label: 'Slow Days',         icon: <Icon name="arrowDown" size={16} /> },
  sales_anomaly:     { label: 'Sales Anomaly',     icon: <Icon name="attention" size={16} /> },
  menu_performance:  { label: 'Menu Performance',  icon: <Icon name="star"      size={16} /> },
  operational:       { label: 'Operational',       icon: <Icon name="sync"      size={16} /> },
  customer_behavior: { label: 'Customer Behavior', icon: <Icon name="insights"  size={16} /> },
};

const FALLBACK_CATEGORY: CategoryConfig = { label: 'General', icon: <Icon name="dot" size={16} /> };

function getCategoryConfig(category: string): CategoryConfig {
  return CATEGORY_CONFIG[category as InsightCategory] ?? FALLBACK_CATEGORY;
}

// ─── Status tabs ───────────────────────────────────────────

const STATUS_TABS: { key: InsightStatus; label: string }[] = [
  { key: 'active',    label: 'Active' },
  { key: 'completed', label: 'Completed' },
  { key: 'dismissed', label: 'Dismissed' },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatGeneratedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** Validate + normalise the raw insights array from any of the API responses. */
function parseInsights(raw: unknown): Insight[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Insight =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.category === 'string' &&
        typeof item.title === 'string' && item.title.length > 0 &&
        typeof item.explanation === 'string' && item.explanation.length > 0 &&
        typeof item.metric === 'string' &&
        typeof item.action === 'string' && item.action.length > 0,
    )
    // Normalise optional fields so older/partial payloads still render.
    .map((i) => ({
      ...i,
      priority: (['high', 'medium', 'low'] as Priority[]).includes(i.priority) ? i.priority : 'medium',
      impact: i.impact ?? '',
      link: (i.link in LINK_CONFIG ? i.link : 'menu') as InsightLink,
    }))
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

const SkeletonCard = () => (
  <div className="bg-surface rounded-lg shadow-panel p-6 space-y-4 animate-pulse">
    <div className="flex gap-2">
      <div className="h-5 w-28 bg-navy-50 rounded-sm" />
      <div className="h-5 w-24 bg-navy-50 rounded-sm" />
    </div>
    <div className="h-5 w-3/4 bg-line rounded" />
    <div className="space-y-2 pt-1">
      <div className="h-3 w-20 bg-navy-50 rounded" />
      <div className="h-4 w-full bg-navy-50 rounded" />
      <div className="h-4 w-5/6 bg-navy-50 rounded" />
    </div>
    <div className="h-9 w-40 bg-navy-50 rounded-md" />
  </div>
);

// ─── Explainability bar ─────────────────────────────────────────────

const CONFIDENCE_CHIP: Record<InsightsMeta['confidence'], string> = {
  high:   'bg-pos-bg text-pos',
  medium: 'bg-warn-bg text-warn',
  low:    'bg-navy-50 text-navy-700',
};

const ExplainabilityBar = ({ meta }: { meta: InsightsMeta }) => {
  const facts = [
    `${meta.source}`,
    `${meta.daysWithData} day${meta.daysWithData === 1 ? '' : 's'} of data`,
    `${meta.ordersAnalyzed.toLocaleString('en-US')} orders`,
    `${meta.itemsAnalyzed} item${meta.itemsAnalyzed === 1 ? '' : 's'}`,
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-ink-3">
      <span className="font-semibold text-ink-2">Analyzed:</span>
      {facts.map((f, i) => (
        <span key={i} className="inline-flex items-center gap-2">
          {i > 0 && <span className="text-line">·</span>}
          {f}
        </span>
      ))}
      <span className={`ml-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-xs font-semibold ${CONFIDENCE_CHIP[meta.confidence]}`}>
        {meta.confidence} confidence
      </span>
      <span className="ml-auto text-ink-3">
        Generated {formatGeneratedAt(meta.generatedAt)}
      </span>
    </div>
  );
};

// ─── Executive Summary ──────────────────────────────────────────────────────────

const ExecutiveSummary = ({ insights }: { insights: Insight[] }) => {
  const highCount = insights.filter((i) => i.priority === 'high').length;
  const mediumCount = insights.filter((i) => i.priority === 'medium').length;
  const top = insights[0];

  return (
    <div className="bg-navy-700 text-white rounded-lg p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-[13px] font-semibold text-white/60">
          What to do next
        </h2>
        <div className="flex gap-2">
          {highCount > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-sm bg-accent text-navy-900 text-xs font-semibold">
              {highCount} high priority
            </span>
          )}
          {mediumCount > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-sm bg-white/10 text-white text-xs font-semibold border border-white/20">
              {mediumCount} this week
            </span>
          )}
        </div>
      </div>

      {top && (
        <div className="space-y-2">
          <p className="text-xl font-semibold tracking-[-0.02em] text-white leading-snug">{top.title}</p>
          <p className="text-sm text-white/80">{top.action}</p>
          <Link
            to={getLinkConfig(top.link).to}
            className="inline-flex items-center gap-2 mt-1 px-3 py-1.5 rounded-md bg-white text-navy-700 text-[13px] font-semibold hover:bg-white/90 transition-colors"
          >
            {getLinkConfig(top.link).label}
            <Icon name="chevron" size={16} className="-rotate-90" />
          </Link>
        </div>
      )}
    </div>
  );
};

// ─── Insight Card ────────────────────────────────────────────────────────────────

interface InsightCardProps {
  insight: Insight;
  tab: InsightStatus;
  isNew: boolean;
  pending: boolean;
  onSetStatus: (next: InsightStatus) => void;
}

const InsightCard = ({ insight, tab, isNew, pending, onSetStatus }: InsightCardProps) => {
  const priorityCfg = PRIORITY_CONFIG[insight.priority] ?? PRIORITY_CONFIG.medium;
  const categoryCfg = getCategoryConfig(insight.category);
  const linkCfg = getLinkConfig(insight.link);

  return (
    <div className="bg-surface rounded-lg shadow-panel flex flex-col">
      {/* Card header — priority + new-since-last-visit + category */}
      <div className="px-6 pt-4 pb-3 flex items-center justify-between gap-2 flex-wrap">
        <span className="inline-flex items-center gap-2">
          <span className={`inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium ${priorityCfg.chip}`}>
            {priorityCfg.label}
          </span>
          {isNew && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-pos-bg text-pos">
              New
            </span>
          )}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-3">
          {categoryCfg.icon}
          {categoryCfg.label}
        </span>
      </div>

      {/* Title + one-sentence explanation */}
      <div className="px-6 pb-3">
        <h3 className="text-base font-semibold text-ink leading-snug">{insight.title}</h3>
        <p className="text-sm text-ink-2 mt-2">{insight.explanation}</p>
      </div>

      {/* Supporting numbers */}
      <div className="mx-6 mb-3 bg-canvas rounded-md px-4 py-3 space-y-1">
        <p className="text-[13px] text-ink-3">
          Supporting numbers
        </p>
        <p className="text-sm font-medium text-ink tnum">{insight.metric}</p>
      </div>

      {/* Expected impact */}
      <div className="mx-6 mb-3 flex items-baseline gap-2">
        <p className="text-[13px] text-ink-3 flex-shrink-0">
          Impact
        </p>
        <p className="text-sm font-medium text-ink">{insight.impact}</p>
      </div>

      {/* Recommended action + investigate link */}
      <div className="mt-auto mx-6 mb-4 space-y-3">
        <div className="space-y-1">
          <p className="text-[13px] text-ink-3">
            Recommended action
          </p>
          <p className="text-sm text-ink">{insight.action}</p>
        </div>
        <Link
          to={linkCfg.to}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-surface text-[13px] font-medium text-navy-700 hover:bg-navy-50 transition-colors"
        >
          {linkCfg.label}
          <Icon name="chevron" size={16} className="-rotate-90" />
        </Link>
      </div>

      {/* Workflow actions, persisted insights only */}
      {insight.id && (
        <div className="border-t border-line px-6 py-3 flex items-center gap-2">
          {tab === 'active' ? (
            <>
              <button
                onClick={() => onSetStatus('completed')}
                disabled={pending}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-surface text-[13px] font-medium text-pos hover:bg-pos-bg transition-colors disabled:opacity-60"
              >
                <Icon name="check" size={16} />
                Mark done
              </button>
              <button
                onClick={() => onSetStatus('dismissed')}
                disabled={pending}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-surface text-[13px] font-medium text-ink-3 hover:bg-canvas transition-colors disabled:opacity-60"
              >
                <Icon name="close" size={16} />
                Dismiss
              </button>
            </>
          ) : (
            <>
              <span className="text-xs font-medium text-ink-3">
                {tab === 'completed' ? 'Completed' : 'Dismissed'}
                {insight.resolved_at ? ` ${formatGeneratedAt(insight.resolved_at)}` : ''}
              </span>
              <button
                onClick={() => onSetStatus('active')}
                disabled={pending}
                className="ml-auto inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-surface text-[13px] font-medium text-navy-700 hover:bg-navy-50 transition-colors disabled:opacity-60"
              >
                <Icon name="undo" size={16} />
                Reactivate
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

// ─── Main component ───────────────────────────────────────────────────────────

const InsightsPanel = () => {
  const { session } = useAuth();
  const { restaurant } = useRestaurant();
  const [fetchState, setFetchState] = useState<FetchState>({ status: 'idle' });
  const [tab, setTab] = useState<InsightStatus>('active');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // ISO timestamp of the PREVIOUS visit to this panel — insights first seen
  // after it get the "New" badge. null on the very first visit (badging every
  // card would be noise, so nothing is marked).
  const [newSince, setNewSince] = useState<string | null>(null);

  useEffect(() => {
    if (!restaurant?.id) return;
    const key = `riq:insights-last-visit:${restaurant.id}`;
    setNewSince(localStorage.getItem(key));
    localStorage.setItem(key, new Date().toISOString());
  }, [restaurant?.id]);

  const load = useCallback((status: InsightStatus) => {
    if (!session) {
      setFetchState({ status: 'error', message: 'Not authenticated. Please sign in again.' });
      return;
    }

    const controller = new AbortController();
    setFetchState({ status: 'loading' });
    setActionError(null);

    (async () => {
      try {
        const result = await apiJson<InsightsResult | null>(`/api/insights?status=${status}`, {
          signal: controller.signal,
        });

        const valid = parseInsights(result?.insights);
        setFetchState(
          valid.length === 0
            ? { status: 'empty', meta: result?.meta }
            : { status: 'data', insights: valid, meta: result?.meta },
        );
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setFetchState({
          status: 'error',
          message: err instanceof Error ? err.message : 'An unexpected error occurred.',
        });
      }
    })();

    return () => controller.abort();
  }, [session]);

  useEffect(() => {
    const cleanup = load(tab);
    return cleanup;
  }, [load, tab]);

  // On-demand regeneration: POST /refresh is the only call here that
  // spends Claude money — a plain GET is just a table read now. Failures keep
  // the current list on screen instead of nuking it to an error state.
  const refresh = async () => {
    setIsRefreshing(true);
    setActionError(null);
    try {
      const result = await apiJson<InsightsResult | null>(
        '/api/insights/refresh',
        { method: 'POST' },
        'Refresh failed',
      );
      const valid = parseInsights(result?.insights);
      setFetchState(
        valid.length === 0
          ? { status: 'empty', meta: result?.meta }
          : { status: 'data', insights: valid, meta: result?.meta },
      );
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Refresh failed. Try again shortly.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const setInsightStatus = async (insight: Insight, next: InsightStatus) => {
    if (!insight.id || actioningId) return;
    setActioningId(insight.id);
    setActionError(null);
    try {
      await apiJson(
        `/api/insights/${insight.id}`,
        { method: 'PATCH', body: JSON.stringify({ status: next }) },
        'Update failed',
      );
      // The insight left this tab's status — drop its card.
      setFetchState((prev) => {
        if (prev.status !== 'data') return prev;
        const remaining = prev.insights.filter((i) => i.id !== insight.id);
        return remaining.length === 0
          ? { status: 'empty', meta: prev.meta }
          : { ...prev, insights: remaining };
      });
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to update insight.');
    } finally {
      setActioningId(null);
    }
  };

  const isNewInsight = (insight: Insight): boolean =>
    Boolean(
      tab === 'active' &&
      newSince &&
      insight.first_seen_at &&
      new Date(insight.first_seen_at).getTime() > new Date(newSince).getTime(),
    );

  // The active tab's empty state depends on WHY it's empty: not enough synced
  // data yet (onboarding nudge) vs. every insight actioned (all caught up).
  const emptyMeta = fetchState.status === 'empty' ? fetchState.meta : undefined;
  const hasEnoughData = (emptyMeta?.daysWithData ?? 0) >= 3;

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">AI Insights</h1>
          <p className="mt-1 text-sm text-ink-3">
            {restaurant ? `${restaurant.name} · ` : ''}Prioritized actions from your last 30 days
          </p>
        </div>
        {tab === 'active' && (fetchState.status === 'data' || fetchState.status === 'empty') && (
          <button
            onClick={() => { void refresh(); }}
            disabled={isRefreshing}
            className="flex items-center gap-2 h-10 px-4 rounded-md border border-line bg-surface text-[13px] font-semibold text-ink-2 hover:bg-canvas transition-colors flex-shrink-0 disabled:opacity-60"
          >
            <Icon name="sync" size={16} className={isRefreshing ? 'animate-spin' : ''} />
            {isRefreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </div>

      {/* Status tabs */}
      <div className="flex gap-1 bg-canvas border border-line rounded-md p-1 w-fit">
        {STATUS_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-1.5 rounded-sm text-[13px] font-medium transition-colors ${
              tab === t.key
                ? 'bg-surface text-navy-700 shadow-sm'
                : 'text-ink-3 hover:text-ink-2'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Action error — kept out of the main fetch state so a failed button
          click or refresh doesn't wipe the list off the screen. */}
      {actionError && (
        <div className="flex items-center gap-2 bg-neg-bg border border-neg/30 rounded-md px-4 py-2 text-[13px] font-medium text-neg">
          <Icon name="attention" size={16} className="flex-shrink-0" />
          {actionError}
        </div>
      )}

      {/* Loading */}
      {fetchState.status === 'loading' && (
        <div className="space-y-6">
          {tab === 'active' && <div className="bg-navy-700/10 rounded-lg h-[160px] animate-pulse" />}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <SkeletonCard /><SkeletonCard /><SkeletonCard />
          </div>
        </div>
      )}

      {/* Error */}
      {fetchState.status === 'error' && (
        <div className="bg-surface rounded-lg shadow-panel p-8 text-center space-y-3">
          <Icon name="attention" size={24} className="text-neg mx-auto" />
          <p className="text-sm font-medium text-neg">{fetchState.message}</p>
          <button
            onClick={() => { load(tab); }}
            className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 transition-colors"
          >
            Try again
          </button>
        </div>
      )}

      {/* Empty */}
      {fetchState.status === 'empty' && (
        tab !== 'active' ? (
          <div className="bg-surface rounded-lg shadow-panel p-12 text-center space-y-3">
            <Icon name={tab === 'completed' ? 'check' : 'close'} size={24} className="text-ink-3 mx-auto" />
            <p className="text-base font-semibold text-ink-2">
              No {tab} insights
            </p>
            <p className="text-sm text-ink-3 max-w-xs mx-auto">
              {tab === 'completed'
                ? 'Insights you mark done will show up here.'
                : 'Insights you dismiss will show up here.'}
            </p>
          </div>
        ) : hasEnoughData ? (
          <div className="bg-surface rounded-lg shadow-panel p-12 text-center space-y-3">
            <Icon name="check" size={24} className="text-pos mx-auto" />
            <p className="text-base font-semibold text-ink-2">You're all caught up</p>
            <p className="text-sm text-ink-3 max-w-xs mx-auto">
              Every recommendation has been actioned. New insights appear automatically after your
              next sync, or hit Refresh to regenerate now.
            </p>
          </div>
        ) : (
          <div className="bg-surface rounded-lg shadow-panel p-12 text-center space-y-3">
            <Icon name="insights" size={24} className="text-ink-3 mx-auto" />
            <p className="text-base font-semibold text-ink-2">No insights yet</p>
            <p className="text-sm text-ink-3 max-w-xs mx-auto">
              Connect your Square POS and sync at least 3 days of sales. AI recommendations appear once there's enough data to analyze.
            </p>
            <Link
              to="/integrations"
              className="inline-flex items-center mt-2 px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 transition-colors"
            >
              Connect Square
            </Link>
          </div>
        )
      )}

      {/* Data */}
      {fetchState.status === 'data' && (
        <div className="space-y-6">
          {tab === 'active' && <ExecutiveSummary insights={fetchState.insights} />}
          {tab === 'active' && fetchState.meta && <ExplainabilityBar meta={fetchState.meta} />}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {fetchState.insights.map((insight, idx) => (
              <InsightCard
                key={insight.id ?? `${insight.category}-${idx}`}
                insight={insight}
                tab={tab}
                isNew={isNewInsight(insight)}
                pending={actioningId === insight.id}
                onSetStatus={(next) => { void setInsightStatus(insight, next); }}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default InsightsPanel;
