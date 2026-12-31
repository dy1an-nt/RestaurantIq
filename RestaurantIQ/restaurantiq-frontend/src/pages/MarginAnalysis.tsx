import { useCallback, useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { apiJson } from '../lib/api';
import { formatCents, formatDollars } from '../lib/format';
import EmptyState from '../components/EmptyState';
import { Icon } from '../components/Icons';

interface MarginItem {
  id: string;
  name: string;
  category: string;
  price_cents: number;
  cost_cents: number;
  profit_cents: number;
  margin_percent: number;
  orders_30d: number;
  revenue_30d_cents: number;
  profit_30d_cents: number;
}

interface MissingCostItem {
  id: string;
  name: string;
  price_cents: number;
}

interface MarginSummary {
  averageMarginPercent: number;
  totalProfitCents: number;
  worstItem: { name: string; margin_percent: number } | null;
  bestItem: { name: string; margin_percent: number } | null;
  analyzedItems: number;
  missingCosts: number;
  negativeMarginItems: number;
  healthyItems: number;
}

interface MarginsData {
  summary: MarginSummary;
  negativeMarginItems: MarginItem[];
  repricingCandidates: MarginItem[];
  lowVelocityPremiumItems: MarginItem[];
  healthyPerformers: MarginItem[];
  missingCostItems: MissingCostItem[];
}

const fmtPct = (pct: number) => `${pct.toFixed(1)}%`;

const marginColorClass = (pct: number): string => {
  if (pct < 0) return 'text-neg';
  if (pct < 25) return 'text-warn';
  if (pct < 50) return 'text-ink';
  return 'text-pos';
};

interface CategorySectionProps {
  title: string;
  description: string;
  items: MarginItem[];
  accent: 'red' | 'yellow' | 'green' | 'navy';
  emptyText: string;
}

const accentBadgeClass: Record<CategorySectionProps['accent'], string> = {
  red: 'bg-neg-bg text-neg',
  yellow: 'bg-warn-bg text-warn',
  green: 'bg-pos-bg text-pos',
  navy: 'bg-navy-100 text-navy-800',
};

const TH = 'px-4 first:pl-6 last:pr-6 py-3 text-[13px] font-medium text-ink-2 whitespace-nowrap';

const PAGE_SIZE = 10;

const PAGE_BUTTON =
  'inline-flex items-center gap-1 h-10 px-3 rounded-md border border-line bg-surface text-[13px] font-medium text-navy-700 hover:bg-navy-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500 disabled:opacity-50 disabled:pointer-events-none';

const CategorySection = ({ title, description, items, accent, emptyText }: CategorySectionProps) => {
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(items.length / PAGE_SIZE);
  const firstIndex = page * PAGE_SIZE;
  const pageItems = items.slice(firstIndex, firstIndex + PAGE_SIZE);

  return (
    <div className="bg-surface rounded-lg shadow-panel overflow-hidden">
      <div className="px-6 py-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          <p className="text-sm text-ink-3 mt-0.5">{description}</p>
        </div>
        <span className={`flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium ${accentBadgeClass[accent]}`}>
          {items.length} item{items.length === 1 ? '' : 's'}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="px-6 py-6 text-sm text-ink-3">{emptyText}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left whitespace-nowrap [&_td:first-child]:pl-6 [&_td:last-child]:pr-6">
            <thead>
              <tr className="bg-navy-50 border-t border-line">
                <th className={TH}>Item</th>
                <th className={TH}>Category</th>
                <th className={`${TH} text-right`}>Price</th>
                <th className={`${TH} text-right`}>Cost</th>
                <th className={`${TH} text-right`}>Margin</th>
                <th className={`${TH} text-right`}>30d Orders</th>
                <th className={`${TH} text-right`}>30d Profit</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => (
                <tr key={item.id} className="border-t border-line hover:bg-canvas">
                  <td className="px-4 py-3 text-sm font-medium text-ink">{item.name}</td>
                  <td className="px-4 py-3 text-sm text-ink-3">{item.category}</td>
                  <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.price_cents)}</td>
                  <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.cost_cents)}</td>
                  <td className={`px-4 py-3 text-right text-sm font-semibold tnum ${marginColorClass(item.margin_percent)}`}>
                    {fmtPct(item.margin_percent)}
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{item.orders_30d}</td>
                  <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.profit_30d_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pageCount > 1 && (
        <nav
          aria-label={`${title} pages`}
          className="px-6 py-3 border-t border-line flex items-center justify-between gap-4"
        >
          <p className="text-[13px] text-ink-3 tnum" aria-live="polite">
            {firstIndex + 1} to {Math.min(firstIndex + PAGE_SIZE, items.length)} of {items.length}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage(page - 1)}
              disabled={page === 0}
              className={PAGE_BUTTON}
            >
              <Icon name="chevron" size={16} className="rotate-90" />
              Previous
            </button>
            <button
              type="button"
              onClick={() => setPage(page + 1)}
              disabled={page === pageCount - 1}
              className={PAGE_BUTTON}
            >
              Next
              <Icon name="chevron" size={16} className="-rotate-90" />
            </button>
          </div>
        </nav>
      )}
    </div>
  );
};

/**
 * `embedded` is set when this renders inside the consolidated Margins tab shell,
 * which owns the page title — so the component suppresses its own <h1> header to
 * avoid a duplicate title. Standalone (legacy /margins direct) it shows its own.
 */
const MarginAnalysis = ({ embedded = false }: { embedded?: boolean }) => {
  const [data, setData] = useState<MarginsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchMargins = useCallback(async (signal: AbortSignal) => {
    return apiJson<MarginsData>('/api/analytics/margins', { signal });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const result = await fetchMargins(controller.signal);
        if (!cancelled) setData(result);
      } catch (err: unknown) {
        if (cancelled) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load margin data');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fetchMargins]);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="animate-pulse bg-line rounded h-24" />
        <div className="animate-pulse bg-line rounded h-24" />
        <div className="animate-pulse bg-line rounded h-24" />
      </div>
    );
  }

  const isEmpty =
    data !== null &&
    data.negativeMarginItems.length === 0 &&
    data.repricingCandidates.length === 0 &&
    data.lowVelocityPremiumItems.length === 0 &&
    data.healthyPerformers.length === 0 &&
    data.missingCostItems.length === 0 &&
    data.summary.totalProfitCents === 0 &&
    data.summary.averageMarginPercent === 0;

  const averageMarginColor =
    data && data.summary.averageMarginPercent > 40
      ? 'text-pos'
      : data && data.summary.averageMarginPercent >= 20
      ? 'text-warn'
      : 'text-neg';

  const allItems: MarginItem[] = [];
  if (data) {
    const seen = new Set<string>();
    for (const item of [
      ...data.negativeMarginItems,
      ...data.repricingCandidates,
      ...data.lowVelocityPremiumItems,
      ...data.healthyPerformers,
    ]) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        allItems.push(item);
      }
    }
  }

  const chartData = allItems
    .filter((item) => item.profit_30d_cents > 0)
    .sort((a, b) => b.profit_30d_cents - a.profit_30d_cents)
    .slice(0, 10)
    .map((item) => ({ name: item.name, profit: item.profit_30d_cents }));

  return (
    <div className="space-y-8">
      {!embedded && (
        <header>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Margin Analysis</h1>
          <p className="mt-1 text-sm text-ink-3">
            Margins by item, repricing opportunities, and top contributors
          </p>
        </header>
      )}

      {error && (
        <div className="rounded-md bg-neg-bg border border-neg/30 px-4 py-3 text-sm text-neg">
          {error}
        </div>
      )}

      {!error && isEmpty && (
        <EmptyState
          icon="margins"
          title="No margin data yet"
          description="Add cost data to your menu items to see profitability analysis. Costs are entered from the Dashboard menu table."
          action={{ label: 'Add cost data', to: '/' }}
        />
      )}

      {!error && data && !isEmpty && (
        <>
          {/* Profit and margin lead; the item callouts are supporting detail. */}
          <div className="bg-surface rounded-lg shadow-panel p-6 grid grid-cols-1 lg:grid-cols-[auto_1fr] gap-6 lg:gap-12">
            <div className="flex flex-wrap gap-x-12 gap-y-6">
              <div>
                <p className="text-sm text-ink-2">30-day profit</p>
                <p className="mt-1 text-[32px] leading-none font-semibold tracking-[-0.02em] text-ink tnum">
                  {formatDollars(data.summary.totalProfitCents)}
                </p>
              </div>
              <div>
                <p className="text-sm text-ink-2">Average margin</p>
                <p className={`mt-1 text-[32px] leading-none font-semibold tracking-[-0.02em] tnum ${averageMarginColor}`}>
                  {fmtPct(data.summary.averageMarginPercent)}
                </p>
              </div>
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 lg:border-l lg:border-line lg:pl-12 text-sm">
              <div className="min-w-0">
                <dt className="text-ink-3">Best margin</dt>
                <dd className="mt-1 font-medium text-ink truncate">{data.summary.bestItem?.name ?? '—'}</dd>
                {data.summary.bestItem && (
                  <dd className={`tnum ${marginColorClass(data.summary.bestItem.margin_percent)}`}>
                    {fmtPct(data.summary.bestItem.margin_percent)}
                  </dd>
                )}
              </div>
              <div className="min-w-0">
                <dt className="text-ink-3">Lowest margin</dt>
                <dd className="mt-1 font-medium text-ink truncate">{data.summary.worstItem?.name ?? '—'}</dd>
                {data.summary.worstItem && (
                  <dd className={`tnum ${marginColorClass(data.summary.worstItem.margin_percent)}`}>
                    {fmtPct(data.summary.worstItem.margin_percent)}
                  </dd>
                )}
              </div>
              <div>
                <dt className="text-ink-3">Items without a cost</dt>
                <dd className="mt-1 font-medium text-ink tnum">{data.summary.missingCosts}</dd>
              </div>
            </dl>
          </div>

          <div className="bg-surface rounded-lg shadow-panel p-6">
            <h2 className="text-base font-semibold text-ink mb-4">
              Top Items by Profit Contribution (30d)
            </h2>
            {chartData.length === 0 ? (
              <p className="text-sm text-ink-3 text-center py-8">No profit data available</p>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <BarChart
                  layout="vertical"
                  data={chartData}
                  margin={{ left: 0, right: 24, top: 0, bottom: 0 }}
                >
                  <XAxis
                    type="number"
                    tickFormatter={(v: number) => formatDollars(v)}
                    tick={{ fontSize: 12, fill: '#667080' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={120}
                    tick={{ fontSize: 12, fill: '#667080' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    formatter={(v) => formatCents(Number(v))}
                    contentStyle={{ borderRadius: '8px', border: '1px solid #e4e7ec', fontSize: '13px' }}
                  />
                  <Bar dataKey="profit" fill="#1e3a5f" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          <CategorySection
            title="Negative Margin Items"
            description="These items cost more than they sell for. Fix pricing or costs immediately."
            items={data.negativeMarginItems}
            accent="red"
            emptyText="No negative-margin items detected."
          />

          <CategorySection
            title="Repricing Candidates"
            description="High-demand items with thin margins. Small price increases likely have low customer resistance."
            items={data.repricingCandidates}
            accent="yellow"
            emptyText="No obvious repricing opportunities identified."
          />

          <CategorySection
            title="Low Visibility Premium Items"
            description="High-margin items with low sales. Consider featuring on menus, promotions, or staff recommendations."
            items={data.lowVelocityPremiumItems}
            accent="navy"
            emptyText="No underexposed premium items found."
          />

          <CategorySection
            title="Healthy Performers"
            description="High-margin, high-volume items, your core profitability drivers. Worth protecting and promoting."
            items={data.healthyPerformers}
            accent="green"
            emptyText="Not enough data to identify healthy performers yet."
          />

          {data.missingCostItems.length > 0 && (
            <div className="bg-surface rounded-lg shadow-panel overflow-hidden">
              <div className="px-6 py-4 flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-semibold text-ink">Missing Cost Items</h2>
                  <p className="text-sm text-ink-3 mt-0.5">
                    Add item costs to unlock profitability analytics.
                  </p>
                </div>
                <span className="flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium bg-navy-50 text-ink-2">
                  {data.missingCostItems.length} item{data.missingCostItems.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left whitespace-nowrap [&_td:first-child]:pl-6 [&_td:last-child]:pr-6">
                  <thead>
                    <tr className="bg-navy-50 border-t border-line">
                      <th className={TH}>Item</th>
                      <th className={`${TH} text-right`}>Price</th>
                      <th className={TH}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.missingCostItems.map((item) => (
                      <tr key={item.id} className="border-t border-line hover:bg-canvas">
                        <td className="px-4 py-3 text-sm font-medium text-ink">{item.name}</td>
                        <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.price_cents)}</td>
                        <td className="px-4 py-3">
                          <span className="flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium bg-navy-50 text-ink-2">
                            Cost Missing
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default MarginAnalysis;
