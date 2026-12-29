import { formatDollars } from '../../lib/format';

interface TopItemDataPoint {
  name: string;
  revenue_cents: number;
  orders: number;
}

interface Props {
  data: TopItemDataPoint[] | undefined;
  loading: boolean;
}

const Skeleton = () => (
  <div className="h-[280px] bg-canvas rounded animate-pulse" />
);

const Empty = () => (
  <div className="h-[280px] flex items-center justify-center text-sm text-ink-3">
    No item data available
  </div>
);

const TopItemsChart = ({ data, loading }: Props) => {
  if (loading) return <Skeleton />;
  if (!data || data.length === 0) return <Empty />;

  const rows = [...data].sort((a, b) => b.revenue_cents - a.revenue_cents).slice(0, 6);
  const max = Math.max(...rows.map((r) => r.revenue_cents), 1);

  return (
    <div className="flex flex-col gap-3 mt-2">
      {rows.map((r) => (
        <div
          key={r.name}
          className="grid grid-cols-[minmax(0,140px)_1fr_56px] items-center gap-3"
        >
          <span className="text-[13px] font-medium text-ink whitespace-nowrap overflow-hidden text-ellipsis" title={r.name}>
            {r.name}
          </span>
          <span className="block h-3 bg-canvas rounded-sm overflow-hidden">
            <span
              className="block h-full rounded-sm bg-navy-700"
              style={{ width: `${(r.revenue_cents / max) * 100}%` }}
            />
          </span>
          <span className="text-[13px] font-semibold text-ink text-right tnum">{formatDollars(r.revenue_cents)}</span>
        </div>
      ))}
    </div>
  );
};

export default TopItemsChart;
