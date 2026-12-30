/**
 * Sample orders for the public demo restaurant.
 *
 * Each day's orders depend only on its date, so a refresh adds the days that are
 * missing and never rewrites the ones already stored. That also makes a repeated
 * refresh harmless: the same date always yields the same external ids.
 *
 * Trends have to hold on whatever day someone opens the demo. Three dishes each
 * lose ground for 21 days, then recover, and their cycles start 7 days apart. On
 * any date, at least one of them is down more than 20% on the week before.
 */
import { lineCents } from '../../lib/lineCents';
import type { NormalizedOrder, OrderItemRow } from '../ingestion/types';
import { DEMO_RESTAURANT_ID } from './demoAccount';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DemoMenuItem {
  external_id: string;
  name: string;
  category: string;
  price_cents: number;
  /** null shows how the app handles an item whose cost was never entered. */
  cost_cents: number | null;
  /** Relative chance of being ordered. */
  weight: number;
  /** Start day of this dish's 21-day slide, for the three that have one. */
  slideOffset?: number;
}

export const DEMO_MENU: readonly DemoMenuItem[] = [
  { external_id: 'demo-wagyu-burger', name: 'Wagyu Burger', category: 'Mains', price_cents: 2800, cost_cents: 1150, weight: 20 },
  { external_id: 'demo-grilled-salmon', name: 'Grilled Salmon', category: 'Mains', price_cents: 3200, cost_cents: 1980, weight: 12, slideOffset: 0 },
  { external_id: 'demo-bbq-ribs', name: 'BBQ Ribs', category: 'Mains', price_cents: 3600, cost_cents: 2480, weight: 11, slideOffset: 7 },
  { external_id: 'demo-chicken-tenders', name: 'Chicken Tenders', category: 'Mains', price_cents: 1800, cost_cents: 520, weight: 13 },
  { external_id: 'demo-mushroom-risotto', name: 'Mushroom Risotto', category: 'Mains', price_cents: 2400, cost_cents: 700, weight: 12, slideOffset: 14 },
  { external_id: 'demo-truffle-fries', name: 'Truffle Fries', category: 'Appetizers', price_cents: 1200, cost_cents: 340, weight: 24 },
  { external_id: 'demo-caesar-salad', name: 'Caesar Salad', category: 'Appetizers', price_cents: 1300, cost_cents: 330, weight: 12 },
  { external_id: 'demo-lava-cake', name: 'Chocolate Lava Cake', category: 'Desserts', price_cents: 1100, cost_cents: 260, weight: 10 },
  { external_id: 'demo-tiramisu', name: 'Tiramisu', category: 'Desserts', price_cents: 1000, cost_cents: 270, weight: 4 },
  { external_id: 'demo-lemonade', name: 'House Lemonade', category: 'Drinks', price_cents: 500, cost_cents: 70, weight: 18 },
  { external_id: 'demo-cold-brew', name: 'Cold Brew', category: 'Drinks', price_cents: 550, cost_cents: 90, weight: 9 },
  { external_id: 'demo-soup', name: 'Soup of the Day', category: 'Appetizers', price_cents: 900, cost_cents: null, weight: 6 },
];

/** Orders on an average day for each weekday, Sunday first. */
const WEEKDAY_ORDERS = [88, 52, 56, 64, 74, 112, 120];
/** Share of orders by hour. Stored in UTC, which is how the app displays hours. */
const HOURS = [
  [11, 5], [12, 11], [13, 9], [14, 4], [15, 3], [16, 4],
  [17, 8], [18, 15], [19, 17], [20, 13], [21, 7],
] as const;
const LINES = [[1, 25], [2, 38], [3, 25], [4, 12]] as const;
const QUANTITIES = [[1, 84], [2, 14], [3, 2]] as const;
const DELIVERY_PERCENT = 18;
const TAX_BPS = 825;
const SLIDE_DAYS = 21;
const SLIDE_PER_DAY = 0.935;

/** mulberry32: a small seeded generator, so a date always gives the same orders. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function weighted<T>(rng: () => number, options: readonly (readonly [T, number])[]): T {
  let roll = rng() * options.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [value, weight] of options) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return options[options.length - 1][0];
}

/**
 * A shuffled list of `count` dishes in proportion to their weights. Drawing each
 * line at random instead would swing a dish's weekly total enough to hide or fake
 * the trends described above.
 */
function dealDishes(
  rng: () => number,
  menu: readonly (readonly [DemoMenuItem, number])[],
  count: number,
): DemoMenuItem[] {
  const step = menu.reduce((sum, [, weight]) => sum + weight, 0) / count;
  const start = rng();
  const deck: DemoMenuItem[] = [];
  let reached = 0;
  for (const [item, weight] of menu) {
    reached += weight;
    while (deck.length < count && (deck.length + start) * step < reached) deck.push(item);
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function itemWeight(item: DemoMenuItem, epochDay: number): number {
  if (item.slideOffset === undefined) return item.weight;
  const daysIntoSlide = (epochDay + item.slideOffset) % SLIDE_DAYS;
  return item.weight * 1.6 * SLIDE_PER_DAY ** daysIntoSlide;
}

/** Every order for one UTC date (YYYY-MM-DD). */
export function buildDemoDay(date: string): NormalizedOrder[] {
  const midnight = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(midnight)) throw new Error(`buildDemoDay: bad date "${date}"`);
  const epochDay = midnight / DAY_MS;
  const rng = createRng(epochDay * 7919);

  const base = WEEKDAY_ORDERS[new Date(midnight).getUTCDay()];
  const count = Math.round(base * (0.94 + rng() * 0.12));
  const menu = DEMO_MENU.map((item) => [item, itemWeight(item, epochDay)] as const);

  const lineCounts = Array.from({ length: count }, () => weighted(rng, LINES));
  const dishes = dealDishes(rng, menu, lineCounts.reduce((sum, n) => sum + n, 0));

  return lineCounts.map((lineCount, i) => {
    const source = rng() * 100 < DELIVERY_PERCENT ? 'doordash' as const : 'square' as const;
    const orderedAt = midnight + weighted(rng, HOURS) * 3_600_000 + Math.floor(rng() * 3600) * 1000;

    const lines = new Map<string, OrderItemRow>();
    for (const item of dishes.splice(0, lineCount)) {
      if (lines.has(item.external_id)) continue;
      lines.set(item.external_id, {
        menu_item_external_id: item.external_id,
        quantity: weighted(rng, QUANTITIES),
        unit_price_cents: item.price_cents,
      });
    }
    const items = [...lines.values()];
    const subtotal = items.reduce((sum, it) => sum + lineCents(it.quantity, it.unit_price_cents), 0);

    return {
      order: {
        restaurant_id: DEMO_RESTAURANT_ID,
        source,
        external_id: `demo-${date}-${i}`,
        ordered_at: new Date(orderedAt).toISOString(),
        total_cents: subtotal + Math.round((subtotal * TAX_BPS) / 10_000),
      },
      items,
    };
  });
}
