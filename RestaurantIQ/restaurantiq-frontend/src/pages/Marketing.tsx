import { useEffect, useState } from 'react';
import { apiJson } from '../lib/api';
import { useRestaurant } from '../components/restaurant/RestaurantContext';
import Icon from '../components/Icons';
import { useAuth } from '../components/auth/AuthContext';

interface MenuItem {
  id: string;
  name: string;
  category: string;
  price_cents: number;
  revenue_30d_cents: number;
  orders_30d: number;
  trend: 'up' | 'down' | 'flat';
}

interface PromoIdea {
  title: string;
  description: string;
}

interface MarketingResult {
  captions: string[];
  hashtags: string[];
  promoIdeas: PromoIdea[];
}

/** Saved example for the demo, where generating is turned off. */
const DEMO_ITEM = 'Truffle Fries';
const DEMO_RESULT: MarketingResult = {
  captions: [
    'Crispy, golden, and gone before the burgers land. Truffle Fries, $12.',
    'You said you would share the Truffle Fries. We have all told that lie.',
    'Friday plan: one table, two forks, Truffle Fries first.',
  ],
  hashtags: ['TheRusticFork', 'TruffleFries', 'AustinEats'],
  promoIdeas: [
    { title: 'Monday fries', description: 'Offer Truffle Fries at a lower price with any main on Mondays, the quietest day of the week.' },
    { title: 'Start with fries', description: 'Have servers suggest Truffle Fries while the table reads the menu. They keep most of their price after food cost.' },
  ],
};

const TONES = ['casual', 'hype', 'premium', 'family-friendly', 'trendy', 'late-night'] as const;
const PLATFORMS = ['instagram', 'twitter', 'facebook', 'tiktok', 'general'] as const;

// ---------------------------------------------------------------------------
// Skeleton shown while AI is generating
// ---------------------------------------------------------------------------
const ResultsSkeleton = () => (
  <div className="space-y-4 animate-pulse">
    {[0, 1, 2].map((i) => (
      <div key={i} className="border border-line-2 rounded-md p-4 space-y-2">
        <div className="h-3 bg-line rounded w-full" />
        <div className="h-3 bg-line rounded w-5/6" />
        <div className="h-3 bg-line rounded w-4/6" />
      </div>
    ))}
    <div className="flex flex-wrap gap-2 pt-2">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="h-5 w-16 bg-line rounded-sm" />
      ))}
    </div>
  </div>
);

// ---------------------------------------------------------------------------
// Results panel content
// ---------------------------------------------------------------------------
const ResultsPanel = ({ result }: { result: MarketingResult }) => {
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const handleCopy = (text: string, idx: number) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(idx);
      setTimeout(() => setCopiedId(null), 2000);
    }).catch(() => {
      // clipboard API unavailable — silently ignore
    });
  };

  const captions = result.captions ?? [];
  const hashtags = result.hashtags ?? [];
  const promoIdeas = result.promoIdeas ?? [];

  return (
    <div className="space-y-6">
      {/* Captions */}
      <div>
        <h3 className="text-base font-semibold text-ink mb-3">
          Captions
        </h3>
        {captions.length === 0 ? (
          <p className="text-sm text-ink-3">No captions generated.</p>
        ) : (
          <div className="divide-y divide-line">
            {captions.map((caption, idx) => (
              <div key={idx} className="flex items-start justify-between gap-4 py-3 text-sm text-ink leading-relaxed">
                <p>{caption}</p>
                <div className="flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopy(caption, idx)}
                    className="flex items-center gap-1.5 rounded text-[13px] font-medium text-ink-2 hover:text-navy-700 transition-colors"
                  >
                    <Icon name={copiedId === idx ? 'check' : 'copy'} size={16} />
                    {copiedId === idx ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Hashtags — omit section entirely when empty */}
      {hashtags.length > 0 && (
        <div>
          <h3 className="text-base font-semibold text-ink mb-3">
            Hashtags
          </h3>
          <div className="flex flex-wrap gap-2">
            {hashtags.map((tag, idx) => (
              <span
                key={idx}
                className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-navy-50 text-navy-700"
              >
                #{tag}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Promo Ideas */}
      <div>
        <h3 className="text-base font-semibold text-ink mb-3">
          Promo Ideas
        </h3>
        {promoIdeas.length === 0 ? (
          <p className="text-sm text-ink-3">No promo ideas generated.</p>
        ) : (
          <div className="divide-y divide-line">
            {promoIdeas.map((idea, idx) => (
              <div key={idx} className="py-3">
                <p className="text-sm font-semibold text-ink">{idea.title}</p>
                <p className="mt-1 text-sm text-ink-2 leading-relaxed">{idea.description}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------
const Marketing = () => {
  const { restaurant } = useRestaurant();
  const { isDemo } = useAuth();

  const [menuItems, setMenuItems] = useState<MenuItem[] | null>(null);
  const [menuItemsError, setMenuItemsError] = useState<string | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<string>('');
  const [tone, setTone] = useState<string>('casual');
  const [platform, setPlatform] = useState<string>('instagram');
  const [result, setResult] = useState<MarketingResult | null>(isDemo ? DEMO_RESULT : null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);

  // Fetch menu items on mount / when restaurant changes
  useEffect(() => {
    if (!restaurant) return;
    let cancelled = false;
    const controller = new AbortController();
    setMenuItems(null);
    setMenuItemsError(null);

    (async () => {
      try {
        const items = await apiJson<MenuItem[]>('/api/menu-items', {
          signal: controller.signal,
        });
        if (!cancelled) {
          setMenuItems(items);
          if (items.length > 0) {
            const example = isDemo ? items.find((i) => i.name === DEMO_ITEM) : undefined;
            setSelectedItemId((example ?? items[0]).id);
          }
        }
      } catch (err: unknown) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        if (!cancelled) {
          setMenuItemsError(err instanceof Error ? err.message : 'Failed to load menu items');
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [restaurant, isDemo]);

  const handleGenerate = async () => {
    if (!selectedItemId || generating) return;
    setGenerating(true);
    setGenError(null);
    setResult(null);

    try {
      const generated = await apiJson<MarketingResult>('/api/marketing/generate', {
        method: 'POST',
        body: JSON.stringify({ menuItemId: selectedItemId, tone, platform }),
      });
      setResult(generated);
    } catch (err: unknown) {
      setGenError(err instanceof Error ? err.message : 'Generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const labelClass = 'block text-sm font-medium text-ink-2 mb-1';
  const selectClass =
    'w-full rounded-md border border-line px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy-500';
  const primaryBtn =
    'w-full bg-navy-700 text-white px-4 py-2 rounded-md text-sm font-medium hover:bg-navy-800 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2';
  const outlineBtn =
    'w-full border border-line text-ink-2 px-4 py-2 rounded-md text-sm font-medium hover:bg-canvas disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2';

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-ink">Marketing Copy</h1>
        <p className="mt-1 text-sm text-ink-3">
          Generate platform-ready captions and promo ideas
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.6fr] gap-6 items-start">
        {/* ---------------------------------------------------------------- */}
        {/* Left panel — generation form                                     */}
        {/* ---------------------------------------------------------------- */}
        <div className="bg-surface rounded-lg shadow-panel p-6 space-y-4">
          {/* Menu item selector */}
          <div>
            <label htmlFor="menu-item" className={labelClass}>
              Menu Item
            </label>
            {menuItemsError ? (
              <p className="text-sm text-neg">{menuItemsError}</p>
            ) : (
              <select
                id="menu-item"
                className={selectClass}
                value={selectedItemId}
                onChange={(e) => setSelectedItemId(e.target.value)}
                disabled={menuItems === null}
              >
                {menuItems === null ? (
                  <option value="">Loading items…</option>
                ) : menuItems.length === 0 ? (
                  <option value="">No menu items found</option>
                ) : (
                  menuItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.category})
                    </option>
                  ))
                )}
              </select>
            )}
          </div>

          {/* Tone selector */}
          <div>
            <label htmlFor="tone" className={labelClass}>
              Tone
            </label>
            <select
              id="tone"
              className={selectClass}
              value={tone}
              onChange={(e) => setTone(e.target.value)}
            >
              {TONES.map((t) => (
                <option key={t} value={t}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
          </div>

          {/* Platform selector */}
          <div>
            <label htmlFor="platform" className={labelClass}>
              Platform
            </label>
            <select
              id="platform"
              className={selectClass}
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
            >
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p.charAt(0).toUpperCase() + p.slice(1)}
                </option>
              ))}
            </select>
          </div>

          {/* Generate button */}
          <button
            type="button"
            className={primaryBtn}
            disabled={generating || !selectedItemId}
            onClick={handleGenerate}
          >
            {generating && (
              <Icon name="sync" size={16} className="animate-spin" />
            )}
            {generating ? 'Generating…' : 'Generate'}
          </button>
        </div>

        {/* ---------------------------------------------------------------- */}
        {/* Right panel — results                                            */}
        {/* ---------------------------------------------------------------- */}
        <div className="bg-surface rounded-lg shadow-panel p-6">
          {/* Error banner */}
          {genError && (
            <div className="mb-4 rounded-md bg-neg-bg border border-neg/30 px-4 py-3 text-sm text-neg">
              {genError}
            </div>
          )}

          {/* Skeleton while generating (first run — no result yet) */}
          {generating && result === null && <ResultsSkeleton />}

          {/* Empty state — nothing generated yet */}
          {!generating && result === null && !genError && (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <Icon name="edit" size={24} className="mb-3 text-ink-3" />
              <p className="text-sm text-ink-3">
                Select an item and tone, then generate.
              </p>
            </div>
          )}

          {/* Results */}
          {result !== null && (
            <>
              {/* If currently regenerating, show skeleton on top of stale results */}
              {generating ? (
                <ResultsSkeleton />
              ) : (
                <ResultsPanel result={result} />
              )}

              {/* Regenerate button — always shown once there's a result */}
              {!generating && (
                <div className="mt-6">
                  <button
                    type="button"
                    className={outlineBtn}
                    disabled={generating || !selectedItemId}
                    onClick={handleGenerate}
                  >
                    Regenerate
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default Marketing;
