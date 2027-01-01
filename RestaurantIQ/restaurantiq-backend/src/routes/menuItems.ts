import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from '../db';
import { authMiddleware } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { requireRestaurant } from '../middleware/requireRestaurant';
import { ApiError } from '../middleware/errorHandler';
import { utcDateDaysAgo } from '../lib/dates';
import { selectAllPaged } from '../lib/selectAllPaged';


// Editable fields on a menu item. Every field is optional, but at least one
// must be present, and each is normalized to exactly what the DB should store
// (trim name; empty category → null; cost_cents a non-negative integer or null).
// This replaces ~60 lines of hand-rolled per-field validation in the handler.
const updateMenuItemSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'name cannot be empty')
      .max(200, 'name must be 200 characters or fewer')
      .optional(),
    category: z
      .string()
      .max(100, 'category must be 100 characters or fewer')
      .nullable()
      .optional()
      .transform((v) => {
        if (v === undefined || v === null) return v;
        const t = v.trim();
        return t.length === 0 ? null : t;
      }),
    cost_cents: z
      .number()
      .finite('cost_cents must be a finite number')
      .int('cost_cents must be an integer (no decimals)')
      .min(0, 'cost_cents must be zero or greater')
      .max(100000000, 'cost_cents must not exceed 100000000 ($1,000,000)')
      .nullable()
      .optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined || b.category !== undefined || b.cost_cents !== undefined,
    { message: 'No fields to update' },
  );

/** Sources whose syncs overwrite an item's name and category. */
const SYNCED_FROM: Record<string, string> = { square: 'Square', doordash: 'DoorDash' };

interface MenuItemRow {
  id: string;
  name: string;
  category: string | null;
  price_cents: number;
  cost_cents: number | null;
  source: string | null;
}

interface SummaryRow {
  menu_item_id: string | null;
  date: string;
  total_revenue_cents: number | null;
  total_orders: number | null;
}

const listMenuItems = async (req: Request, res: Response) => {
  const restaurantId = req.restaurantId!;

  let items: MenuItemRow[];
  try {
    items = await selectAllPaged<MenuItemRow>((from, to) =>
      supabase
        .from('menu_items')
        .select('id, name, category, price_cents, cost_cents, source')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    );
  } catch (cause) {
    throw new ApiError(500, 'Failed to fetch menu items', { cause });
  }

  const today = new Date();
  // The trend compares two full 14-day periods. Today is left out because its
  // sales are still coming in, and an uneven split makes steady sales look down.
  const todayStr = utcDateDaysAgo(0, today);
  const recentFrom = utcDateDaysAgo(14, today);
  const priorFrom = utcDateDaysAgo(28, today);

  let summaries: SummaryRow[];
  try {
    summaries = await selectAllPaged<SummaryRow>((from, to) =>
      supabase
        .from('daily_summaries')
        .select('menu_item_id, date, total_revenue_cents, total_orders')
        .eq('restaurant_id', restaurantId)
        .gte('date', utcDateDaysAgo(30, today))
        .order('date', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    );
  } catch (cause) {
    throw new ApiError(500, 'Failed to fetch summaries', { cause });
  }

  const byItem = new Map<string, { rev: number; ord: number; recentRev: number; priorRev: number }>();
  for (const s of summaries) {
    if (!s.menu_item_id) continue;
    const key = s.menu_item_id;
    const bucket = byItem.get(key) ?? { rev: 0, ord: 0, recentRev: 0, priorRev: 0 };
    bucket.rev += s.total_revenue_cents ?? 0;
    bucket.ord += s.total_orders ?? 0;
    if (s.date >= recentFrom && s.date < todayStr) bucket.recentRev += s.total_revenue_cents ?? 0;
    else if (s.date >= priorFrom && s.date < recentFrom) bucket.priorRev += s.total_revenue_cents ?? 0;
    byItem.set(key, bucket);
  }

  const trendOf = (recent: number, prior: number): 'up' | 'down' | 'flat' => {
    if (prior === 0) return recent > 0 ? 'up' : 'flat';
    const change = (recent - prior) / prior;
    if (change >= 0.2) return 'up';
    if (change <= -0.2) return 'down';
    return 'flat';
  };

  const data = items.map((item) => {
    const stats = byItem.get(item.id) ?? { rev: 0, ord: 0, recentRev: 0, priorRev: 0 };
    return {
      ...item,
      revenue_30d_cents: stats.rev,
      orders_30d: stats.ord,
      trend: trendOf(stats.recentRev, stats.priorRev),
    };
  });

  return res.json({ data, error: null });
};

const updateMenuItem = async (req: Request, res: Response) => {
  const restaurantId = req.restaurantId!;
  const { itemId } = req.params;

  // Body is already validated + normalized by updateMenuItemSchema; build the
  // update payload from exactly the fields the client supplied.
  const { name, category, cost_cents } = req.body as z.infer<typeof updateMenuItemSchema>;
  const updates: Record<string, unknown> = {};
  if (name !== undefined) updates.name = name;
  if (category !== undefined) updates.category = category;
  if (cost_cents !== undefined) updates.cost_cents = cost_cents;

  // The next sync would overwrite these two, so refuse them instead of losing
  // the edit later. The source of an item never changes, so reading it first is safe.
  if (name !== undefined || category !== undefined) {
    const { data: item, error: itemErr } = await supabase
      .from('menu_items')
      .select('source')
      .eq('id', itemId)
      .eq('restaurant_id', restaurantId)
      .maybeSingle();
    if (itemErr) throw new ApiError(500, 'Failed to update menu item', { cause: itemErr });
    const provider = SYNCED_FROM[item?.source ?? ''];
    if (provider) {
      throw new ApiError(409, `This item's name and category come from ${provider}. Change them there.`);
    }
  }

  const { data: updated, error: updateErr } = await supabase
    .from('menu_items')
    .update(updates)
    .eq('id', itemId)
    .eq('restaurant_id', restaurantId)
    .select('id, name, category, price_cents, cost_cents, source')
    .maybeSingle();

  if (updateErr) throw new ApiError(500, 'Failed to update menu item', { cause: updateErr });
  if (!updated) {
    return res.status(404).json({ data: null, error: 'Menu item not found' });
  }

  return res.status(200).json({ data: updated, error: null });
};

/**
 * /api/menu-items: the caller's own menu, scoped by the restaurant that
 * requireRestaurant resolves from the JWT. The client sends no restaurant id.
 */
const router = Router();
router.use(authMiddleware);
router.use(requireRestaurant());
router.get('/', listMenuItems);
router.patch('/:itemId', validateBody(updateMenuItemSchema), updateMenuItem);

export default router;
