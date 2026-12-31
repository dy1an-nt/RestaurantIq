import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiJson } from '../lib/api';
import { useRestaurant } from './restaurant/RestaurantContext';
import EditMenuItemModal, { MenuItemPatch } from './EditMenuItemModal';
import Icon from './Icons';
import { formatCents, formatDollars } from '../lib/format';

interface MenuItem {
  id: string;
  name: string;
  category: string | null;
  price_cents: number;
  cost_cents: number | null;
  revenue_30d_cents: number;
  orders_30d: number;
  trend: 'up' | 'down' | 'flat';
  source: string | null;
}

/** Below this share of the price left after cost, an item is called out. */
const LOW_MARGIN_PCT = 30;
/** Low-margin items listed beside the table before it becomes a second table. */
const MAX_LOW_MARGIN_NOTES = 2;

/** Percent of the price left after cost, or null when it can't be worked out. */
function marginPct(item: MenuItem): number | null {
  if (item.cost_cents === null || item.price_cents <= 0) return null;
  return Math.round((100 * (item.price_cents - item.cost_cents)) / item.price_cents);
}

const TrendBadge = ({ trend }: { trend: MenuItem['trend'] }) => {
  if (trend === 'flat') return <span className="text-[13px] text-ink-3">Stable</span>;
  const up = trend === 'up';
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-1 rounded-sm text-[13px] font-medium ${up ? 'bg-pos-bg text-pos' : 'bg-neg-bg text-neg'}`}
    >
      <Icon name={up ? 'arrowUp' : 'arrowDown'} size={16} />
      {up ? 'Trending' : 'Declining'}
    </span>
  );
};

interface RowProps {
  item: MenuItem;
  savedItemId: string | null;
  onEdit: (item: MenuItem) => void;
}

const Row = ({ item, savedItemId, onEdit }: RowProps) => {
  const margin = marginPct(item);
  return (
    <tr className="hover:bg-canvas transition-colors border-t border-line whitespace-nowrap">
      <td className="px-4 py-3 font-medium text-ink">
        {item.name}
        {savedItemId === item.id && (
          <span className="ml-2 px-1.5 py-0.5 rounded-sm text-xs font-medium bg-pos-bg text-pos">Saved</span>
        )}
      </td>
      <td className="px-4 py-3 text-ink-2">{item.category ?? '—'}</td>
      <td className="px-4 py-3 text-right tnum">{formatCents(item.price_cents)}</td>
      <td className="px-4 py-3 text-right tnum">
        {item.cost_cents === null ? (
          <button
            type="button"
            onClick={() => onEdit(item)}
            aria-label={`Add cost for ${item.name}`}
            className="py-1 font-medium text-navy-700 underline underline-offset-4 hover:text-navy-900"
          >
            Add cost
          </button>
        ) : (
          formatCents(item.cost_cents)
        )}
      </td>
      <td className="px-4 py-3 text-right tnum">{margin === null ? <span className="text-ink-3">—</span> : `${margin}%`}</td>
      <td className="px-4 py-3 text-right tnum">{item.orders_30d.toLocaleString('en-US')}</td>
      <td className="px-4 py-3 text-right font-medium text-ink tnum">{formatDollars(item.revenue_30d_cents)}</td>
      <td className="px-4 py-3"><TrendBadge trend={item.trend} /></td>
      <td className="pl-1 pr-3.5 py-3 text-right">
        <button
          type="button"
          onClick={() => onEdit(item)}
          aria-label={`Edit ${item.name}`}
          className="px-2 py-1 rounded-md text-[13px] font-medium text-ink-2 hover:bg-navy-100 hover:text-navy-700 transition-colors"
        >
          Edit
        </button>
      </td>
    </tr>
  );
};

const COLUMNS = [
  { h: 'Item', r: false },
  { h: 'Category', r: false },
  { h: 'Price', r: true },
  { h: 'Cost', r: true },
  { h: 'Margin', r: true },
  { h: 'Orders', r: true },
  { h: 'Sales', r: true },
  { h: 'Trend', r: false },
];

const NOTE_ACTION =
  'mt-3 inline-flex items-center h-10 px-4 rounded-md bg-navy-50 text-navy-700 text-[13px] font-medium hover:bg-navy-100 transition-colors';

const Note = ({ children }: { children: React.ReactNode }) => (
  <li className="py-4 first:pt-3 last:pb-0 text-sm text-ink-2">{children}</li>
);

const Shell = ({ children }: { children: React.ReactNode }) => (
  <div className="bg-surface rounded-lg shadow-panel overflow-hidden">{children}</div>
);

const MenuItemsTable = () => {
  const { restaurant } = useRestaurant();
  const [items, setItems] = useState<MenuItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [savedItemId, setSavedItemId] = useState<string | null>(null);

  useEffect(() => {
    if (!restaurant) return;
    let cancelled = false;
    const controller = new AbortController();
    setItems(null);
    setError(null);

    (async () => {
      try {
        const data = await apiJson<MenuItem[]>('/api/menu-items', {
          signal: controller.signal,
        });
        if (!cancelled) setItems(data);
      } catch (err: unknown) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        setError(err instanceof Error ? err.message : 'Failed to load menu items');
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [restaurant]);

  const handleSaved = (updated: MenuItemPatch) => {
    setItems((prev) => {
      if (!prev) return prev;
      return prev.map((row) => {
        if (row.id !== updated.id) return row;
        // Merge only the fields the API returns; keep local analytics fields intact
        return {
          ...row,
          name: updated.name,
          category: updated.category,
          cost_cents: updated.cost_cents,
        };
      });
    });
    setEditingItem(null);
    // Show "Saved" pill on the row for 2 seconds
    setSavedItemId(updated.id);
    setTimeout(() => setSavedItemId((prev) => (prev === updated.id ? null : prev)), 2000);
  };

  if (error) {
    return <Shell><div className="px-6 py-8 text-sm text-neg">Failed to load menu items: {error}</div></Shell>;
  }
  if (items === null) {
    return <Shell><div className="px-6 py-8 text-sm text-ink-3">Loading menu items…</div></Shell>;
  }
  if (items.length === 0) {
    return (
      <Shell>
        <div className="p-12 text-center">
          <p className="text-lg font-semibold text-ink">No menu items yet</p>
          <p className="text-sm text-ink-3 mt-2">
            Connect your Square POS and sync your catalog to see menu performance data.
          </p>
          <div className="mt-6 flex items-center justify-center gap-3">
            <Link
              to="/integrations"
              className="px-4 py-2 bg-navy-700 text-white text-sm font-medium rounded-md hover:bg-navy-800 transition-colors"
            >
              {restaurant?.pos_connected ? 'Run sync' : 'Connect Square'}
            </Link>
          </div>
        </div>
      </Shell>
    );
  }

  const sorted = [...items].sort((a, b) => b.revenue_30d_cents - a.revenue_30d_cents);
  const missingCost = sorted.filter((i) => i.cost_cents === null);
  const lowMargin = sorted
    .flatMap((item) => {
      const margin = marginPct(item);
      return margin !== null && margin < LOW_MARGIN_PCT ? [{ item, margin }] : [];
    })
    .sort((a, b) => a.margin - b.margin)
    .slice(0, MAX_LOW_MARGIN_NOTES);
  const hasNotes = missingCost.length > 0 || lowMargin.length > 0;

  return (
    <>
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className={`min-w-0 ${hasNotes ? 'xl:col-span-9' : 'xl:col-span-12'}`}>
          <Shell>
            <h2 className="px-6 py-4 text-base font-semibold text-ink">Menu items</h2>
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-sm text-ink-2 border-collapse [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
                <thead>
                  <tr className="bg-navy-50 border-t border-line">
                    {COLUMNS.map((c) => (
                      <th
                        key={c.h}
                        scope="col"
                        className={`px-4 py-3 text-[13px] font-medium text-ink-2 whitespace-nowrap ${c.r ? 'text-right' : 'text-left'}`}
                      >
                        {c.h}
                      </th>
                    ))}
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((item) => (
                    <Row key={item.id} item={item} savedItemId={savedItemId} onEdit={setEditingItem} />
                  ))}
                </tbody>
              </table>
            </div>
          </Shell>
        </div>

        {hasNotes && (
          <aside aria-labelledby="menu-notes" className="xl:col-span-3 self-start bg-surface rounded-lg shadow-panel p-6">
            <h2 id="menu-notes" className="text-base font-semibold text-ink">Needs attention</h2>
            <ul className="divide-y divide-line">
              {missingCost.length > 0 && (
                <Note>
                  <p>
                    {missingCost.length === 1
                      ? `${missingCost[0].name} has no cost set`
                      : `${missingCost.length} items have no cost set, starting with ${missingCost[0].name}`}
                  </p>
                  <button type="button" onClick={() => setEditingItem(missingCost[0])} className={NOTE_ACTION}>
                    Add cost
                  </button>
                </Note>
              )}
              {lowMargin.map(({ item, margin }) => (
                <Note key={item.id}>
                  <p>
                    {margin > 0 ? `${item.name} keeps only ${margin}% after cost` : `${item.name} makes no money after cost`}
                  </p>
                  <Link to="/margins" className={NOTE_ACTION}>See margins</Link>
                </Note>
              ))}
            </ul>
          </aside>
        )}
      </div>

      {editingItem && restaurant && (
        <EditMenuItemModal
          item={{
            id: editingItem.id,
            name: editingItem.name,
            category: editingItem.category,
            price_cents: editingItem.price_cents,
            cost_cents: editingItem.cost_cents,
            source: editingItem.source,
          }}
          onClose={() => setEditingItem(null)}
          onSaved={handleSaved}
        />
      )}
    </>
  );
};

export default MenuItemsTable;
