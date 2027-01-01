import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from '../db';
import { authMiddleware } from '../middleware/auth';
import { requireRestaurant } from '../middleware/requireRestaurant';
import { ApiError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { createAiRateLimiter } from '../middleware/rateLimit';
import { generateMarketingCopy } from '../services/marketingService';
import { utcDateDaysAgo } from '../lib/dates';

const router = Router();
// Authenticate first so the rate limiter can key on the user id, then cap how
// often this Claude-powered endpoint can be called (cost protection),
// then resolve the caller's restaurant.
router.use(authMiddleware);
router.use(createAiRateLimiter());
router.use(requireRestaurant());

/** Plenty to choose a pairing from, and keeps the prompt small on a very large menu. */
const MAX_MENU_NAMES = 100;

// All three fields are required non-empty strings; trimming is applied so the
// handler (and the LLM prompt) never sees surrounding whitespace.
const generateSchema = z.object({
  menuItemId: z.string().trim().min(1, 'menuItemId, tone, and platform are required'),
  tone: z.string().trim().min(1, 'menuItemId, tone, and platform are required'),
  platform: z.string().trim().min(1, 'menuItemId, tone, and platform are required'),
});

// ---------------------------------------------------------------------------
// POST /api/marketing/generate
// Generates social media captions, hashtags, and promo ideas for a menu item.
// Tenant scoping: restaurant resolved from req.user.sub — no client-supplied
// restaurantId is accepted.
// ---------------------------------------------------------------------------
router.post(
  '/generate',
  validateBody(generateSchema),
  async (req: Request, res: Response) => {
  const { menuItemId, tone, platform } = req.body as z.infer<typeof generateSchema>;

  // Verify the requested menu item belongs to this tenant.
  const { data: item, error: iErr } = await supabase
    .from('menu_items')
    .select('id, name, category, price_cents, cost_cents')
    .eq('id', menuItemId)
    .eq('restaurant_id', req.restaurantId!)
    .single();

  if (iErr || !item) {
    return res.status(404).json({ data: null, error: 'Menu item not found' });
  }

  // Gather last-30-days performance data for this specific item.
  const sinceStr = utcDateDaysAgo(30);

  const { data: summaries, error: sErr } = await supabase
    .from('daily_summaries')
    .select('date, total_quantity, total_revenue_cents, total_orders')
    .eq('restaurant_id', req.restaurantId!)
    .eq('menu_item_id', menuItemId)
    .gte('date', sinceStr)
    .order('date', { ascending: true });

  if (sErr) throw new ApiError(500, 'Failed to fetch performance data', { cause: sErr });

  // Gather recent alerts for this item (up to 3, newest first).
  const { data: alerts, error: aErr } = await supabase
    .from('alerts')
    .select('type, severity, title, message')
    .eq('restaurant_id', req.restaurantId!)
    .eq('menu_item_id', menuItemId)
    .order('created_at', { ascending: false })
    .limit(3);

  if (aErr) throw new ApiError(500, 'Failed to fetch alert data', { cause: aErr });

  // What else the restaurant sells, so promo ideas pair the item with real dishes.
  const { data: menu, error: mErr } = await supabase
    .from('menu_items')
    .select('name')
    .eq('restaurant_id', req.restaurantId!)
    .order('name', { ascending: true })
    .limit(MAX_MENU_NAMES);

  if (mErr) throw new ApiError(500, 'Failed to fetch menu', { cause: mErr });

  // Square and DoorDash can each have a row for the same dish.
  const otherItems = Array.from(new Set((menu ?? []).map((m) => m.name as string))).filter(
    (name) => name !== item.name,
  );

  try {
    const result = await generateMarketingCopy({
      item: {
        name: (item as { name: string; category: string; price_cents: number }).name,
        category: (item as { name: string; category: string; price_cents: number }).category,
        price_cents: (item as { name: string; category: string; price_cents: number }).price_cents,
      },
      tone,
      platform,
      summaries: (summaries ?? []) as Array<{
        date: string;
        total_quantity: number;
        total_revenue_cents: number;
        total_orders: number;
      }>,
      alerts: (alerts ?? []) as Array<{
        type: string;
        severity: string;
        title: string;
        message: string;
      }>,
      otherItems,
    });

    return res.json({ data: result, error: null });
  } catch {
    return res.status(502).json({ data: null, error: 'Marketing copy generation unavailable — try again shortly' });
  }
  },
);

export default router;
