import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { supabase } from '../db';
import { authMiddleware } from '../middleware/auth';
import { requireRestaurant } from '../middleware/requireRestaurant';
import { isDemoRequest } from '../middleware/demo';
import { ApiError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { createAiRateLimiter } from '../middleware/rateLimit';
import { FALLBACK } from '../services/anthropicService';
import {
  generateAndPersistInsights,
  getGenerationState,
  getStoredInsights,
  InsightStatus,
  InsightsMeta,
} from '../services/insightsService';

const router = Router();
router.use(authMiddleware);
router.use(requireRestaurant());

// Only the endpoints that can trigger a Claude call sit behind the AI rate
// limiter. GET is a table read, so limiting it would throttle
// plain page loads for no cost benefit.
const aiLimiter = createAiRateLimiter();

const patchInsightSchema = z.object({
  status: z.enum(['active', 'completed', 'dismissed']),
});

const listQuerySchema = z.enum(['active', 'completed', 'dismissed', 'expired']);

/**
 * GET /api/insights[?status=active|completed|dismissed|expired]
 *
 * Reads persisted insights. No Claude call, so p95 is a DB lookup
 * instead of a 25 s model round-trip. `meta` is the stored explainability
 * block from the last generation. Lazy backfill: a restaurant that has never
 * generated (fresh deploy, new signup) generates once inline so the first
 * page view isn't empty.
 */
router.get('/', async (req: Request, res: Response) => {
  const rawStatus = req.query.status;
  let status: InsightStatus = 'active';
  if (rawStatus !== undefined) {
    const parsed = listQuerySchema.safeParse(rawStatus);
    if (!parsed.success) {
      return res
        .status(400)
        .json({ data: null, error: 'status must be one of active, completed, dismissed, expired' });
    }
    status = parsed.data;
  }

  let state = await getGenerationState(req.restaurantId!);
  if (!state && !isDemoRequest(req)) {
    // First read ever for this restaurant — generate now (frequency guard
    // doesn't apply to a restaurant with no state). Failures degrade to an
    // empty list rather than a 5xx; the next sync retries generation.
    try {
      await generateAndPersistInsights(req.restaurantId!, { force: true });
    } catch (err) {
      console.error(
        '[insights] lazy first generation failed:',
        err instanceof Error ? err.message : err,
      );
    }
    state = await getGenerationState(req.restaurantId!);
  }

  const insights = await getStoredInsights(req.restaurantId!, status);
  const meta = (state?.last_meta ?? null) as InsightsMeta | null;

  // Thin-data empty state: preserve the pre-persistence contract of always
  // returning at least the "not enough data yet" insight (not persisted).
  if (status === 'active' && insights.length === 0 && (meta?.daysWithData ?? 0) < 3) {
    return res.json({ data: { insights: FALLBACK.insights, meta }, error: null });
  }

  return res.json({ data: { insights, meta }, error: null });
});

/**
 * POST /api/insights/refresh
 *
 * On-demand regeneration. Bypasses the 6-hour frequency guard (force) but pays
 * the AI rate limit — this is the only user-triggerable Claude call on this
 * router. Returns the fresh active list so the UI can swap in one round trip.
 */
router.post('/refresh', aiLimiter, async (req: Request, res: Response) => {
  try {
    const outcome = await generateAndPersistInsights(req.restaurantId!, { force: true });
    const insights = await getStoredInsights(req.restaurantId!, 'active');
    const state = await getGenerationState(req.restaurantId!);
    return res.json({
      data: {
        insights: insights.length === 0 && outcome.reason === 'insufficient_data'
          ? FALLBACK.insights
          : insights,
        meta: (state?.last_meta ?? null) as InsightsMeta | null,
        refreshed: outcome.generated,
      },
      error: null,
    });
  } catch (err) {
    console.error('[insights] refresh failed:', err instanceof Error ? err.message : err);
    return res
      .status(502)
      .json({ data: null, error: 'AI insights unavailable — try again shortly' });
  }
});

/**
 * PATCH /api/insights/:id
 * Body: { status: "completed" | "dismissed" | "active" }
 *
 * The owner's workflow action, and the product-analytics signal. The update and
 * its insight_events row are saved by one SQL function, which also scopes to the
 * caller's restaurant. An id that isn't theirs is the same 404 as a missing one.
 */
router.patch(
  '/:id',
  validateBody(patchInsightSchema),
  async (req: Request, res: Response) => {
    const { status } = req.body as z.infer<typeof patchInsightSchema>;

    const { data: updated, error } = await supabase.rpc('set_insight_status', {
      p_restaurant_id: req.restaurantId!,
      p_insight_id: req.params.id,
      p_status: status,
    });

    if (error) {
      // 22P02 = invalid uuid syntax. A malformed :id is a 404, not a 500.
      if ((error as { code?: string }).code === '22P02') {
        return res.status(404).json({ data: null, error: 'Insight not found' });
      }
      throw new ApiError(500, 'Failed to update insight', { cause: error });
    }
    if (!updated) {
      return res.status(404).json({ data: null, error: 'Insight not found' });
    }

    return res.json({ data: updated, error: null });
  },
);

export default router;
