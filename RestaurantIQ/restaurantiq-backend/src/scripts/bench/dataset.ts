/**
 * Deterministic order data for the local benchmark.
 *
 * The same size and anchor time always produce the same rows, ids included, so
 * two benchmark runs can be compared. Orders cover the 28 full UTC days before
 * the anchor plus the anchor's own day. That keeps every order inside both the
 * dashboard window (30 calendar days) and the channel margin window (30 x 24h),
 * and leaves about a day before the oldest orders start to age out.
 */
export const BENCH_SIZES = [1_000, 10_000, 50_000] as const;
export type BenchSize = (typeof BENCH_SIZES)[number];

export const BENCH_COMMISSION_BPS = 2000;
export const BENCH_FLAT_FEE_CENTS = 99;

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_DAYS = 28;
const MENU_SIZE = 40;
const CATEGORIES = ['Appetizers', 'Mains', 'Desserts', 'Drinks'];

export interface BenchMenuItem {
  id: string;
  name: string;
  category: string;
  price_cents: number;
  /** 0 marks an item whose cost is unknown, as DoorDash ingestion writes it. */
  cost_cents: number;
}

export interface BenchOrder {
  id: string;
  external_id: string;
  source: 'square' | 'doordash' | 'manual';
  ordered_at: string;
  total_cents: number;
}

export interface BenchOrderItem {
  id: string;
  order_id: string;
  menu_item_id: string | null;
  quantity: number;
  unit_price_cents: number;
}

export interface BenchDataset {
  size: number;
  userId: string;
  restaurantId: string;
  menuItems: BenchMenuItem[];
  orders: BenchOrder[];
  orderItems: BenchOrderItem[];
}

/** mulberry32: a small seeded generator, so runs do not depend on Math.random. */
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

function uuidFrom(rng: () => number): string {
  let hex = '';
  for (let i = 0; i < 4; i++) hex += Math.floor(rng() * 4294967296).toString(16).padStart(8, '0');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

function weighted<T>(rng: () => number, options: readonly (readonly [T, number])[]): T {
  let roll = rng() * options.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [value, weight] of options) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return options[options.length - 1][0];
}

const SOURCES = [['square', 60], ['doordash', 35], ['manual', 5]] as const;
const LINES_PER_ORDER = [[1, 25], [2, 30], [3, 25], [4, 20]] as const;
const QUANTITIES = [[1, 75], [2, 20], [3, 5]] as const;
// UTC hours. Lunch and dinner peaks for a US restaurant land at 16-19 and 22-02.
const HOURS = Array.from({ length: 24 }, (_, hour) => {
  if (hour >= 16 && hour <= 19) return [hour, 8] as const;
  if (hour >= 22 || hour <= 2) return [hour, 10] as const;
  return [hour, 1] as const;
});

export function buildDataset(size: number, anchor: Date): BenchDataset {
  // Ids come from their own generator, so they do not change with the anchor.
  const idRng = createRng(size);
  const rng = createRng(size + 1);

  const userId = uuidFrom(idRng);
  const restaurantId = uuidFrom(idRng);

  const menuItems: BenchMenuItem[] = [];
  for (let i = 0; i < MENU_SIZE; i++) {
    const price = 500 + Math.floor(rng() * 60) * 50;
    menuItems.push({
      id: uuidFrom(idRng),
      name: `Bench Item ${String(i + 1).padStart(2, '0')}`,
      category: CATEGORIES[i % CATEGORIES.length],
      price_cents: price,
      cost_cents: i % 10 === 9 ? 0 : Math.floor((price * (20 + Math.floor(rng() * 30))) / 100),
    });
  }

  const todayMs = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate());
  const firstDayMs = todayMs - FULL_DAYS * DAY_MS;

  const orders: BenchOrder[] = [];
  const orderItems: BenchOrderItem[] = [];
  for (let i = 0; i < size; i++) {
    const day = Math.floor(rng() * (FULL_DAYS + 1));
    const hour = weighted(rng, HOURS);
    let orderedMs = firstDayMs + day * DAY_MS + hour * 3_600_000 + Math.floor(rng() * 3600) * 1000;
    // Orders later than the anchor would be in the future. Move them back a day.
    if (orderedMs > anchor.getTime()) orderedMs -= DAY_MS;

    const source = weighted(rng, SOURCES);
    const orderId = uuidFrom(idRng);
    let subtotal = 0;
    const lines = weighted(rng, LINES_PER_ORDER);
    for (let line = 0; line < lines; line++) {
      const item = menuItems[Math.floor(rng() * menuItems.length)];
      const quantity = weighted(rng, QUANTITIES);
      subtotal += quantity * item.price_cents;
      orderItems.push({
        id: uuidFrom(idRng),
        order_id: orderId,
        // 1% of lines point at a since-deleted item (ON DELETE SET NULL).
        menu_item_id: rng() < 0.01 ? null : item.id,
        quantity,
        unit_price_cents: item.price_cents,
      });
    }
    orders.push({
      id: orderId,
      external_id: `bench-${size}-${i}`,
      source,
      ordered_at: new Date(orderedMs).toISOString(),
      // Order totals include 8% tax, so they differ from the line item sum.
      total_cents: subtotal + Math.floor((subtotal * 8) / 100),
    });
  }

  return { size, userId, restaurantId, menuItems, orders, orderItems };
}
