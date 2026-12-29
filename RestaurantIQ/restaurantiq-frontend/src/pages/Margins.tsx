import { useState } from 'react';
import MarginAnalysis from './MarginAnalysis';
import ChannelMargins from './ChannelMargins';
import LastSyncedIndicator from '../components/LastSyncedIndicator';

/**
 * Consolidated Margins page.
 *
 * Previously "Margins" (item-level profitability) and "Channel Margins"
 * (in-house vs DoorDash) were two separate nav destinations whose distinction
 * an owner wouldn't grasp. They're now two tabs under one "Margins" page: the
 * relationship is obvious, the nav is one item shorter, and each tab reuses its
 * original page component unchanged (rendered with `embedded` so it drops its
 * own title in favor of this shell's).
 */
type TabKey = 'item' | 'channel';

const TABS: { key: TabKey; label: string; subtitle: string }[] = [
  {
    key: 'item',
    label: 'Item Margins',
    subtitle: 'Margins by item, repricing opportunities, and top contributors',
  },
  {
    key: 'channel',
    label: 'Channel Margins',
    subtitle: 'In-house and DoorDash margin after delivery commission · Last 30 days',
  },
];

const Margins = () => {
  const [tab, setTab] = useState<TabKey>('item');
  const active = TABS.find((t) => t.key === tab) ?? TABS[0];

  return (
    <div>
      <div className="mb-4 flex flex-col sm:flex-row items-start justify-between gap-2 sm:gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Margins</h1>
          <p className="mt-1 text-sm text-ink-3">{active.subtitle}</p>
        </div>
        <LastSyncedIndicator />
      </div>

      {/* Tab bar */}
      <div role="tablist" aria-label="Margin views" className="flex gap-1 border-b border-line mb-6">
        {TABS.map((t) => {
          const isActive = t.key === tab;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`margins-tab-${t.key}`}
              aria-selected={isActive}
              aria-controls="margins-tabpanel"
              onClick={() => setTab(t.key)}
              className={`px-4 py-3 -mb-px border-b-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500 rounded-t ${
                isActive
                  ? 'border-navy-700 text-navy-700'
                  : 'border-transparent text-ink-3 hover:text-ink'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" id="margins-tabpanel" aria-labelledby={`margins-tab-${tab}`}>
        {tab === 'item' ? <MarginAnalysis embedded /> : <ChannelMargins embedded />}
      </div>
    </div>
  );
};

export default Margins;
