import { useEffect, useState } from 'react';
import { apiJson } from '../lib/api';
import { useRestaurant } from './restaurant/RestaurantContext';
import InfoTooltip from './InfoTooltip';
import DailySalesBars, { DailySalesPoint } from './charts/DailySalesBars';
import { formatCents, formatDollars } from '../lib/format';

interface HourlyPoint {
  day: number;
  hour: number;
  revenue_cents: number;
  orders: number;
}
interface AnalyticsDashboard {
  revenueTrend: DailySalesPoint[];
  hourlyDistribution: HourlyPoint[];
  meta: { from: string; to: string; earliest_data_date: string | null };
}

interface Summary {
  revenue: number;
  orders: number;
  trend: DailySalesPoint[];
  from: string;
  to: string;
}

interface FigureProps {
  label: string;
  value: string;
  /** Short explanation of what the number means and where it comes from. */
  tooltip: string;
  large?: boolean;
}

const Figure = ({ label, value, tooltip, large = false }: FigureProps) => (
  <div>
    <div className="flex items-center gap-1.5">
      <span className="text-sm font-medium text-ink-2">{label}</span>
      <InfoTooltip text={tooltip} label={`What is ${label}?`} />
    </div>
    <div
      className={`mt-1 font-semibold tracking-[-0.02em] text-ink tnum ${large ? 'text-[44px] leading-none' : 'text-[24px] leading-tight'}`}
    >
      {value}
    </div>
  </div>
);

/**
 * Headline figures beside the daily sales chart, all from the one analytics
 * response the rest of the app uses. We intentionally
 * do NOT show week-over-week deltas: the backend exposes no previous-period
 * comparison, so a "+8.4%" here would be fabricated.
 */
const DashboardKpis = () => {
  const { restaurant } = useRestaurant();
  const [summary, setSummary] = useState<Summary | null>(null);

  useEffect(() => {
    if (!restaurant) return;
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      try {
        const data = await apiJson<AnalyticsDashboard>('/api/analytics/dashboard', {
          signal: controller.signal,
        });
        if (cancelled) return;

        const { revenueTrend: trend, hourlyDistribution, meta } = data;
        const revenue = trend.reduce((s, p) => s + p.revenue_cents, 0);
        const orders = hourlyDistribution.reduce((s, p) => s + p.orders, 0);
        // A new restaurant has less than a full window: start at its first day.
        const first = meta.earliest_data_date;
        const from = first && first > meta.from ? first : meta.from;
        // Nothing to show yet: the table renders its own empty state.
        setSummary(revenue === 0 && orders === 0 ? null : { revenue, orders, trend, from, to: meta.to });
      } catch {
        if (!cancelled) setSummary(null); // peripheral — fail quietly
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [restaurant]);

  if (!summary) return null;

  const { revenue, orders, trend, from, to } = summary;

  return (
    <section aria-label="Sales summary" className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-4 flex flex-col justify-center gap-6">
        <Figure
          large
          label="Menu sales"
          value={formatDollars(revenue)}
          tooltip="Menu-item sales (quantity × item price) over the last 30 days. May differ from your POS gross total, which can also include tax, tips, and discounts."
        />
        <div className="flex lg:flex-col gap-x-10 gap-y-6">
          <Figure
            label="Total orders"
            value={orders.toLocaleString('en-US')}
            tooltip="Number of orders in the last 30 days across all connected channels (Square + DoorDash)."
          />
          <Figure
            label="Average order"
            value={orders > 0 ? formatCents(revenue / orders) : '—'}
            tooltip="30-day menu sales divided by the number of orders in the same window."
          />
        </div>
      </div>
      <div className="lg:col-span-8 bg-surface rounded-2xl shadow-panel p-5 sm:p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-ink">Daily sales</h2>
          <span className="flex items-center gap-1.5 text-[13px] text-ink-3">
            <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-accent" />
            Fridays and Saturdays
          </span>
        </div>
        <DailySalesBars data={trend} from={from} to={to} />
      </div>
    </section>
  );
};

export default DashboardKpis;
