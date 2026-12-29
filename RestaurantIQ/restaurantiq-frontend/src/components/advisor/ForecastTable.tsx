import type { ForecastItem } from '../../lib/advisorApi';
import Icon from '../Icons';
import InfoTooltip from '../InfoTooltip';
import { formatCents } from '../../lib/format';

const confidenceBadge: Record<ForecastItem['confidence'], string> = {
  high: 'bg-pos-bg text-pos',
  medium: 'bg-warn-bg text-warn',
  low: 'bg-navy-50 text-ink-3',
};

interface Props {
  items: ForecastItem[];
}

export default function ForecastTable({ items }: Props) {
  if (items.length === 0) return null;

  return (
    <div className="overflow-x-auto bg-surface rounded-lg shadow-panel">
      <table className="min-w-full text-sm [&_td:first-child]:pl-6 [&_th:first-child]:pl-6 [&_td:last-child]:pr-6 [&_th:last-child]:pr-6">
        <thead className="bg-navy-50 text-[13px] text-ink-2 whitespace-nowrap">
          <tr>
            <th className="px-4 py-3 text-left font-medium">Item</th>
            <th className="px-4 py-3 text-left font-medium">Category</th>
            <th className="px-4 py-3 text-right font-medium">Projected (next 7d)</th>
            <th className="px-4 py-3 text-right font-medium">Actual (last 7d)</th>
            <th className="px-4 py-3 text-right font-medium">Change</th>
            <th className="px-4 py-3 text-left font-medium">
              <span className="inline-flex items-center gap-1">
                Confidence
                <InfoTooltip
                  label="What does confidence mean?"
                  text="How reliable this projection is, based on how much sales history the item has and how steady its recent demand has been. High = lots of consistent data; Low = sparse or volatile."
                />
              </span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line whitespace-nowrap">
          {items.map((item) => (
            <tr key={item.menu_item_id} className="hover:bg-canvas transition-colors">
              <td className="px-4 py-3 font-medium text-ink">{item.name}</td>
              <td className="px-4 py-3 text-ink-3">{item.category}</td>
              <td className="px-4 py-3 text-right tnum">
                <span className="font-semibold text-ink">{item.projected_units_next_7d}</span>
                <span className="block text-ink-3 text-[13px]">
                  {formatCents(item.projected_revenue_next_7d_cents)}
                </span>
              </td>
              <td className="px-4 py-3 text-right tnum">
                <span className="text-ink-2">{item.actual_units_last_7d}</span>
                <span className="block text-ink-3 text-[13px]">
                  {formatCents(item.actual_revenue_last_7d_cents)}
                </span>
              </td>
              <td className="px-4 py-3 text-right tnum">
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    item.trend_direction === 'up'
                      ? 'text-pos'
                      : item.trend_direction === 'down'
                      ? 'text-neg'
                      : 'text-ink-3'
                  }`}
                >
                  <Icon
                    name={item.trend_direction === 'up' ? 'arrowUp' : item.trend_direction === 'down' ? 'arrowDown' : 'flat'}
                    size={16}
                  />
                  {item.percent_change > 0 ? '+' : ''}{item.percent_change}%
                </span>
              </td>
              <td className="px-4 py-3 text-left">
                <span className={`inline-flex px-2 py-0.5 rounded-sm text-xs font-medium capitalize ${confidenceBadge[item.confidence]}`}>
                  {item.confidence}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
