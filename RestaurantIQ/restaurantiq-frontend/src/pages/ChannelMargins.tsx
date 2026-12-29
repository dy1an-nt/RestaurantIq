import { useCallback, useEffect, useState } from 'react';
import EmptyState from '../components/EmptyState';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { apiJson } from '../lib/api';
import { formatCents, formatCompactDollars } from '../lib/format';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ChannelStats {
  gross_cents: number;
  net_cents: number;
  delivery_tax_cents: number;
  order_count: number;
}

interface ItemChannelStats {
  units: number;
  gross_cents: number;
  food_cost_cents: number;
  net_cents: number;
  margin_percent: number;
}

// Delivery stats always carry the allocated delivery tax; in-house never does.
interface ItemDeliveryStats extends ItemChannelStats {
  delivery_tax_cents: number;
}

interface ChannelItem {
  id: string;
  name: string;
  price_cents: number;
  in_house: ItemChannelStats | null;
  delivery: ItemDeliveryStats | null;
  margin_gap_percent: number | null;
}

interface MissingCostItem {
  id: string;
  name: string;
  price_cents: number;
}

interface DeliverySettings {
  doordash_commission_bps: number;
  doordash_flat_fee_cents: number;
}

interface ChannelSummary {
  in_house: ChannelStats;
  delivery: ChannelStats;
  biggest_margin_gap_item: {
    id: string;
    name: string;
    margin_gap_percent: number;
  } | null;
}

interface ChannelMarginsData {
  summary: ChannelSummary;
  items: ChannelItem[];
  settings: DeliverySettings;
  missingCostItems: MissingCostItem[];
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

const fmtPct = (pct: number): string => `${pct.toFixed(1)}%`;

const marginColorClass = (pct: number): string => {
  if (pct < 0) return 'text-neg';
  if (pct < 25) return 'text-warn';
  if (pct < 50) return 'text-ink-2';
  return 'text-pos';
};

const gapColorClass = (gap: number): string => {
  if (gap >= 20) return 'text-neg font-semibold';
  if (gap >= 10) return 'text-warn font-semibold';
  return 'text-ink-2';
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

const SummaryCard = ({
  label,
  value,
  sub,
  valueClass,
}: {
  label: string;
  value: string;
  sub?: string;
  valueClass?: string;
}) => (
  <div className="bg-surface rounded-lg shadow-panel px-6 py-4">
    <p className="text-sm text-ink-2">{label}</p>
    <p className={`text-2xl font-semibold mt-1 tracking-[-0.02em] tnum ${valueClass ?? 'text-ink'}`}>
      {value}
    </p>
    {sub && <p className="text-xs text-ink-3 mt-0.5">{sub}</p>}
  </div>
);

// ---------------------------------------------------------------------------
// Commission settings panel
// ---------------------------------------------------------------------------

interface SettingsPanelProps {
  settings: DeliverySettings;
  onSaved: (s: DeliverySettings) => void;
}

const MAX_COMMISSION_BPS = 5000;
const MAX_FLAT_FEE_CENTS = 2000;

const SettingsPanel = ({ settings, onSaved }: SettingsPanelProps) => {
  // Display values are in percentage (bps / 100) and dollars (cents / 100)
  const [commissionPct, setCommissionPct] = useState<string>(
    (settings.doordash_commission_bps / 100).toFixed(1),
  );
  const [flatFeeDollars, setFlatFeeDollars] = useState<string>(
    (settings.doordash_flat_fee_cents / 100).toFixed(2),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);

  const validate = (): string | null => {
    const pct = parseFloat(commissionPct);
    const fee = parseFloat(flatFeeDollars);
    if (Number.isNaN(pct) || pct < 0 || pct * 100 > MAX_COMMISSION_BPS) {
      return `Commission must be between 0% and ${MAX_COMMISSION_BPS / 100}%`;
    }
    if (Number.isNaN(fee) || fee < 0 || fee * 100 > MAX_FLAT_FEE_CENTS) {
      return `Flat fee must be between $0.00 and $${(MAX_FLAT_FEE_CENTS / 100).toFixed(2)}`;
    }
    return null;
  };

  const handleSave = async () => {
    setSaveError(null);
    setSaveOk(false);
    const validationError = validate();
    if (validationError) {
      setSaveError(validationError);
      return;
    }
    const bps = Math.round(parseFloat(commissionPct) * 100);
    const feeCents = Math.round(parseFloat(flatFeeDollars) * 100);
    setSaving(true);
    try {
      const saved = await apiJson<DeliverySettings | null>('/api/analytics/delivery-economics', {
        method: 'PATCH',
        body: JSON.stringify({
          doordash_commission_bps: bps,
          doordash_flat_fee_cents: feeCents,
        }),
      });
      if (saved) {
        onSaved(saved);
        setSaveOk(true);
        setTimeout(() => setSaveOk(false), 3000);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-surface rounded-lg shadow-panel px-6 py-6">
      <h2 className="text-base font-semibold text-ink mb-1">DoorDash Commission Settings</h2>
      <p className="text-[13px] text-ink-3 mb-4">
        These values are used to compute true delivery-channel margin for every item.
      </p>
      <div className="flex flex-wrap gap-4 items-end">
        <div>
          <label htmlFor="commission-pct" className="block text-xs font-semibold text-ink-2 mb-1">
            Commission rate (%)
          </label>
          <input
            id="commission-pct"
            type="number"
            min="0"
            max="50"
            step="0.1"
            value={commissionPct}
            onChange={(e) => { setCommissionPct(e.target.value); setSaveOk(false); }}
            className="mt-1 block w-32 px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-700 focus:border-navy-700"
          />
        </div>
        <div>
          <label htmlFor="flat-fee" className="block text-xs font-semibold text-ink-2 mb-1">
            Flat fee per order ($)
          </label>
          <input
            id="flat-fee"
            type="number"
            min="0"
            max="20"
            step="0.01"
            value={flatFeeDollars}
            onChange={(e) => { setFlatFeeDollars(e.target.value); setSaveOk(false); }}
            className="mt-1 block w-32 px-3 py-2 border border-line rounded-md text-sm focus:ring-navy-700 focus:border-navy-700"
          />
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 disabled:opacity-50 transition-colors"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {saveError && (
        <p className="mt-3 text-sm text-neg bg-neg-bg border border-neg/20 rounded-md px-3 py-2">
          {saveError}
        </p>
      )}
      {saveOk && (
        <p className="mt-3 text-sm text-pos bg-pos-bg border border-pos/20 rounded-md px-3 py-2">
          Settings saved. Margins recalculated.
        </p>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Per-item grouped bar chart
// ---------------------------------------------------------------------------

interface ChartItem {
  name: string;
  in_house: number | null;
  delivery: number | null;
  gap: number | null;
}

const ChannelBarChart = ({ items }: { items: ChartItem[] }) => {
  const chartData = items.slice(0, 12).map((item) => ({
    name: item.name.length > 16 ? item.name.slice(0, 14) + '…' : item.name,
    'In-house': item.in_house ?? undefined,
    'Delivery': item.delivery ?? undefined,
  }));

  // Even steps that always include 0%. The floor drops below zero only when an
  // item loses money, and the step widens so a very large loss stays readable.
  const lowest = Math.min(0, ...items.slice(0, 12).flatMap((i) => [i.in_house ?? 0, i.delivery ?? 0]));
  const step = [25, 50, 100, 250, 500, 1000].find((s) => (100 - lowest) / s <= 7) ?? 5000;
  const floor = Math.floor(lowest / step) * step;
  const ticks = Array.from({ length: Math.floor((100 - floor) / step) + 1 }, (_, i) => floor + i * step);

  return (
    <ResponsiveContainer width="100%" height={352}>
      <BarChart
        data={chartData}
        margin={{ top: 8, right: 16, left: 0, bottom: 8 }}
        barCategoryGap="30%"
        barGap={4}
      >
        <XAxis
          dataKey="name"
          tick={{ fontSize: 12, fill: '#667080' }}
          tickLine={false}
          axisLine={false}
          interval={0}
          angle={-45}
          textAnchor="end"
          height={88}
        />
        <YAxis
          domain={[floor, 100]}
          ticks={ticks}
          tickFormatter={(v: number) => `${Math.round(v)}%`}
          tick={{ fontSize: 12, fill: '#667080' }}
          tickLine={false}
          axisLine={false}
          width={40}
        />
        <Tooltip
          formatter={(value, name) => {
            const pct = Number(value);
            return [Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '—', String(name)];
          }}
          contentStyle={{
            borderRadius: '8px',
            border: '1px solid #e4e7ec',
            fontSize: '13px',
          }}
          labelStyle={{ color: '#1f2733', fontWeight: 600 }}
        />
        <Legend
          itemSorter={null}
          align="left"
          iconType="square"
          iconSize={10}
          wrapperStyle={{ fontSize: '12px', paddingTop: '4px' }}
        />
        <Bar dataKey="In-house" fill="#1e3a5f" radius={[3, 3, 0, 0]} />
        <Bar dataKey="Delivery" fill="#f26b21" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
};

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

type SortKey = 'gap' | 'in_house' | 'delivery' | 'name';

/**
 * `embedded` is set when this renders inside the consolidated Margins tab shell,
 * which owns the page title — so the component suppresses its own <h1> header.
 */
const ChannelMargins = ({ embedded = false }: { embedded?: boolean }) => {
  const [data, setData] = useState<ChannelMarginsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('gap');
  const [sortAsc, setSortAsc] = useState(false);
  const [refetchKey, setRefetchKey] = useState(0);

  const fetchData = useCallback(async (signal: AbortSignal) => {
    return apiJson<ChannelMarginsData>('/api/analytics/channel-margins', { signal });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const result = await fetchData(controller.signal);
        if (!cancelled) setData(result);
      } catch (err: unknown) {
        if (cancelled) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load channel margins');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fetchData, refetchKey]);

  // Saving settings re-runs the fetch effect (via refetchKey) so the in-flight
  // request is properly cancelled if the component unmounts mid-refetch.
  const handleSettingsSaved = useCallback((updated: DeliverySettings) => {
    setData(prev => (prev ? { ...prev, settings: updated } : prev));
    setRefetchKey(k => k + 1);
  }, []);

  // -------------------------------------------------------------------------
  // Sorted items for table + chart
  // -------------------------------------------------------------------------
  const sortedItems: ChannelItem[] = data
    ? [...data.items].sort((a, b) => {
        let diff = 0;
        if (sortKey === 'gap') {
          diff = (b.margin_gap_percent ?? -Infinity) - (a.margin_gap_percent ?? -Infinity);
        } else if (sortKey === 'in_house') {
          diff =
            (b.in_house?.margin_percent ?? -Infinity) -
            (a.in_house?.margin_percent ?? -Infinity);
        } else if (sortKey === 'delivery') {
          diff =
            (b.delivery?.margin_percent ?? -Infinity) -
            (a.delivery?.margin_percent ?? -Infinity);
        } else {
          diff = a.name.localeCompare(b.name);
        }
        return sortAsc ? -diff : diff;
      })
    : [];

  const handleSortClick = (key: SortKey) => {
    if (sortKey === key) {
      setSortAsc((v) => !v);
    } else {
      setSortKey(key);
      setSortAsc(false);
    }
  };

  const SortHeader = ({
    label,
    sortKeyValue,
    className,
  }: {
    label: string;
    sortKeyValue: SortKey;
    className?: string;
  }) => (
    <th
      className={`px-4 py-3 text-[13px] font-medium text-ink-2 cursor-pointer select-none hover:text-ink whitespace-nowrap ${className ?? ''}`}
      onClick={() => handleSortClick(sortKeyValue)}
    >
      {label}
      {sortKey === sortKeyValue && (
        <span className="ml-1 text-navy-700">{sortAsc ? '↑' : '↓'}</span>
      )}
    </th>
  );

  // -------------------------------------------------------------------------
  // Render states
  // -------------------------------------------------------------------------

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="animate-pulse bg-line rounded h-28" />
        <div className="animate-pulse bg-line rounded h-28" />
        <div className="animate-pulse bg-line rounded h-64" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        {!embedded && (
          <header>
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Channel Margins</h1>
            <p className="mt-1 text-sm text-ink-3">
              In-house and DoorDash margin after commission
            </p>
          </header>
        )}
        <div className="rounded-md bg-neg-bg border border-neg/30 px-4 py-3 text-sm text-neg">
          {error}
        </div>
      </div>
    );
  }

  const isEmpty =
    data !== null &&
    data.items.length === 0 &&
    data.missingCostItems.length === 0;

  if (isEmpty) {
    return (
      <div className="space-y-6">
        {!embedded && (
          <header>
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Channel Margins</h1>
            <p className="mt-1 text-sm text-ink-3">
              In-house and DoorDash margin after commission
            </p>
          </header>
        )}
        {data && (
          <SettingsPanel settings={data.settings} onSaved={handleSettingsSaved} />
        )}
        <EmptyState
          icon="channels"
          title="No channel data yet"
          description="Sync your Square and DoorDash integrations and add item costs to see cross-channel margin analysis."
          action={{ label: 'Go to Integrations', to: '/integrations' }}
        />
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Full render
  // -------------------------------------------------------------------------

  const { summary, settings, missingCostItems } = data!;

  const inHouseNetPct =
    summary.in_house.gross_cents > 0
      ? (summary.in_house.net_cents / summary.in_house.gross_cents) * 100
      : 0;
  const deliveryNetPct =
    summary.delivery.gross_cents > 0
      ? (summary.delivery.net_cents / summary.delivery.gross_cents) * 100
      : 0;

  const chartItems: ChartItem[] = sortedItems.map((item) => ({
    name: item.name,
    in_house: item.in_house?.margin_percent ?? null,
    delivery: item.delivery?.margin_percent ?? null,
    gap: item.margin_gap_percent,
  }));

  return (
    <div className="space-y-8">
      {/* Page header */}
      {!embedded && (
        <header>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Channel Margins</h1>
          <p className="mt-1 text-sm text-ink-3">
            In-house and DoorDash margin after commission · Last 30 days
          </p>
        </header>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard
          label="In-house net margin"
          value={fmtPct(inHouseNetPct)}
          sub={`${summary.in_house.order_count} orders · ${formatCompactDollars(summary.in_house.net_cents)} net`}
          valueClass={marginColorClass(inHouseNetPct)}
        />
        <SummaryCard
          label="Delivery net margin"
          value={fmtPct(deliveryNetPct)}
          sub={`${summary.delivery.order_count} orders · ${formatCompactDollars(summary.delivery.net_cents)} net`}
          valueClass={marginColorClass(deliveryNetPct)}
        />
        <SummaryCard
          label="Delivery tax paid (30d)"
          value={formatCompactDollars(summary.delivery.delivery_tax_cents)}
          sub="DoorDash commission + fees"
          valueClass="text-warn"
        />
        {summary.biggest_margin_gap_item ? (
          <div className="bg-surface rounded-lg shadow-panel px-6 py-4">
            <p className="text-sm text-ink-2">Biggest gap item</p>
            <p className="text-base font-semibold mt-1 text-ink truncate" title={summary.biggest_margin_gap_item.name}>
              {summary.biggest_margin_gap_item.name}
            </p>
            <p className="text-xs text-warn mt-0.5">
              {fmtPct(summary.biggest_margin_gap_item.margin_gap_percent)} margin gap
            </p>
          </div>
        ) : (
          <SummaryCard
            label="Biggest gap item"
            value="—"
            sub="Needs data on both channels"
          />
        )}
      </div>

      {/* Commission settings */}
      <SettingsPanel settings={settings} onSaved={handleSettingsSaved} />

      {/* Grouped bar chart */}
      {sortedItems.length > 0 && (
        <div className="bg-surface rounded-lg shadow-panel px-6 py-6">
          <h2 className="text-base font-semibold text-ink mb-1">Margin by item, in-house and delivery</h2>
          <p className="text-[13px] text-ink-3 mb-4">
            Margin left after food cost, and after the DoorDash commission on delivery orders.
          </p>
          <div className="overflow-x-auto">
            <div className="min-w-[560px]">
              <ChannelBarChart items={chartItems} />
            </div>
          </div>
        </div>
      )}

      {/* Per-item comparison table */}
      {sortedItems.length > 0 && (
        <div className="bg-surface rounded-lg shadow-panel overflow-hidden">
          <div className="px-6 py-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-ink">Per-Item Channel Comparison</h2>
              <p className="text-[13px] text-ink-3 mt-0.5">
                Select a column heading to sort. A dash means no sales on that channel in 30 days.
              </p>
            </div>
            <span className="flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium bg-navy-100 text-navy-700">
              {sortedItems.length} item{sortedItems.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
              <thead>
                <tr className="bg-navy-50 border-t border-line">
                  <SortHeader label="Item" sortKeyValue="name" className="text-left" />
                  <th className="px-4 py-3 text-right text-[13px] font-medium text-ink-2 whitespace-nowrap">
                    Price
                  </th>
                  <SortHeader label="In-house %" sortKeyValue="in_house" className="text-right" />
                  <th className="px-4 py-3 text-right text-[13px] font-medium text-ink-2 whitespace-nowrap">
                    In-house units
                  </th>
                  <SortHeader label="Delivery %" sortKeyValue="delivery" className="text-right" />
                  <th className="px-4 py-3 text-right text-[13px] font-medium text-ink-2 whitespace-nowrap">
                    Delivery units
                  </th>
                  <th className="px-4 py-3 text-right text-[13px] font-medium text-ink-2 whitespace-nowrap">
                    Delivery tax
                  </th>
                  <SortHeader label="Margin gap" sortKeyValue="gap" className="text-right" />
                </tr>
              </thead>
              <tbody>
                {sortedItems.map((item) => (
                  <tr key={item.id} className="border-t border-line hover:bg-canvas transition-colors">
                    <td className="px-4 py-3 text-sm font-semibold text-ink max-w-[180px] truncate" title={item.name}>
                      {item.name}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.price_cents)}</td>
                    <td className={`px-4 py-3 text-right text-sm tnum font-semibold ${item.in_house ? marginColorClass(item.in_house.margin_percent) : 'text-ink-3'}`}>
                      {item.in_house ? fmtPct(item.in_house.margin_percent) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">
                      {item.in_house ? item.in_house.units : '—'}
                    </td>
                    <td className={`px-4 py-3 text-right text-sm tnum font-semibold ${item.delivery ? marginColorClass(item.delivery.margin_percent) : 'text-ink-3'}`}>
                      {item.delivery ? fmtPct(item.delivery.margin_percent) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">
                      {item.delivery ? item.delivery.units : '—'}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">
                      {item.delivery ? formatCents(item.delivery.delivery_tax_cents) : '—'}
                    </td>
                    <td className={`px-4 py-3 text-right text-sm tnum ${item.margin_gap_percent !== null ? gapColorClass(item.margin_gap_percent) : 'text-ink-3'}`}>
                      {item.margin_gap_percent !== null
                        ? `${item.margin_gap_percent > 0 ? '+' : ''}${fmtPct(item.margin_gap_percent)}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Missing cost items */}
      {missingCostItems.length > 0 && (
        <div className="bg-surface rounded-lg shadow-panel overflow-hidden">
          <div className="px-6 py-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-ink">Missing Cost Items</h2>
              <p className="text-[13px] text-ink-3 mt-0.5">
                Add item costs to include these in channel margin analysis.
              </p>
            </div>
            <span className="flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium bg-navy-50 text-ink-2">
              {missingCostItems.length} item{missingCostItems.length === 1 ? '' : 's'}
            </span>
          </div>
          <table className="w-full text-left [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
            <thead>
              <tr className="bg-navy-50 border-t border-line">
                <th className="px-4 py-3 text-[13px] font-medium text-ink-2 whitespace-nowrap">Item</th>
                <th className="px-4 py-3 text-right text-[13px] font-medium text-ink-2 whitespace-nowrap">Price</th>
                <th className="px-4 py-3 text-[13px] font-medium text-ink-2 whitespace-nowrap">Status</th>
              </tr>
            </thead>
            <tbody>
              {missingCostItems.map((item) => (
                <tr key={item.id} className="border-t border-line hover:bg-canvas transition-colors">
                  <td className="px-4 py-3 text-sm font-semibold text-ink">{item.name}</td>
                  <td className="px-4 py-3 text-right text-sm text-ink-2 tnum">{formatCents(item.price_cents)}</td>
                  <td className="px-4 py-3">
                    <span className="flex-shrink-0 whitespace-nowrap rounded-sm px-2 py-0.5 text-xs font-medium bg-warn-bg text-warn">
                      Cost missing
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default ChannelMargins;
