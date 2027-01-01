import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { figuresNotIn } from './figuresNotIn';
import { buildInsightsMessage } from './insightsMessage';
import type { SalesRow } from './salesFigures';

// Where an owner should go to investigate an insight. Maps 1:1 to a real route
// in the frontend (see InsightsPanel LINK_CONFIG) — keep these in sync.
export type InsightLink = 'analytics' | 'forecast' | 'margins' | 'menu' | 'alerts';

// Priority drives both ordering and the chip colour. The AI assigns it directly
// instead of the frontend guessing it from keywords.
export type InsightPriority = 'high' | 'medium' | 'low';

export interface Insight {
  category:
    | 'staffing'
    | 'peak_hours'
    | 'slow_days'
    | 'sales_anomaly'
    | 'menu_performance'
    | 'operational'
    | 'customer_behavior';
  /** How urgently the owner should act. high = today, low = monitor. */
  priority: InsightPriority;
  /** Short headline, under 10 words. */
  title: string;
  /** One sentence: what is happening and why it matters. */
  explanation: string;
  /** The specific numbers cited as evidence. */
  metric: string;
  /** Expected business impact in concrete terms (dollars/week, % of revenue). */
  impact: string;
  /** The single recommended next action. */
  action: string;
  /** Which product area to open to investigate this insight. */
  link: InsightLink;
  /**
   * Exact menu item this insight is about, copied verbatim from the data, or
   * null when it concerns the whole business. Structured (not parsed from the
   * title) because the persistence layer derives insight identity from it —
   * see services/insightsService.ts computeDedupKey.
   */
  menu_item_name: string | null;
}

export interface InsightsResult {
  insights: Insight[];
}

// Ordering weight for sorting; lower sorts first. Exported so the persistence
// layer (insightsService) ranks stored insights identically.
export const PRIORITY_RANK: Record<InsightPriority, number> = { high: 0, medium: 1, low: 2 };

// Runtime contract for one insight coming back from the model. tool_choice
// forces the model to call report_insights, but the API does not guarantee the
// arguments conform to the tool's input_schema — so every insight is validated
// here before it ships through GET /api/insights to any consumer (the SPA
// re-normalizes defensively, but the API contract is enforced server-side).
const insightSchema = z.object({
  category: z.enum([
    'staffing',
    'peak_hours',
    'slow_days',
    'sales_anomaly',
    'menu_performance',
    'operational',
    'customer_behavior',
  ]),
  priority: z.enum(['high', 'medium', 'low']),
  title: z.string().min(1),
  explanation: z.string().min(1),
  metric: z.string(),
  impact: z.string(),
  action: z.string().min(1),
  link: z.enum(['analytics', 'forecast', 'margins', 'menu', 'alerts']),
  // Optional in the tool output (older prompts / model omission) but always
  // present—possibly null—after validation, so downstream code never branches
  // on undefined.
  menu_item_name: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
});

const INSIGHTS_TOOL: Anthropic.Tool = {
  name: 'report_insights',
  description:
    'Report 3–6 prioritized, actionable insights for a restaurant owner based on sales data. ' +
    'Fewer, higher-impact insights are better than many generic ones.',
  input_schema: {
    type: 'object' as const,
    properties: {
      insights: {
        type: 'array',
        minItems: 3,
        maxItems: 6,
        items: {
          type: 'object',
          properties: {
            category: {
              type: 'string',
              enum: [
                'staffing',
                'peak_hours',
                'slow_days',
                'sales_anomaly',
                'menu_performance',
                'operational',
                'customer_behavior',
              ],
            },
            priority: {
              type: 'string',
              enum: ['high', 'medium', 'low'],
              description:
                'high = act today (large revenue at stake / urgent); medium = act this week; ' +
                'low = monitor, no action needed yet. Reserve "high" for at most 1–2 insights.',
            },
            title: {
              type: 'string',
              description: 'Short headline, under 10 words. No numbers — that goes in metric.',
            },
            explanation: {
              type: 'string',
              description: 'ONE plain-English sentence: what is happening and why it matters.',
            },
            metric: {
              type: 'string',
              description:
                'The evidence, with every figure copied from the data, e.g. ' +
                '"$1,108.00 in the last 14 days, -$332.00 (-23.1%) on the 14 before".',
            },
            impact: {
              type: 'string',
              description:
                'What is at stake, using one dollar figure copied from the data with the period it covers, e.g. ' +
                '"$332.00 less over 14 days". Never a figure per day, per week or per year that you worked out.',
            },
            action: {
              type: 'string',
              description: 'ONE recommended next action, phrased as an imperative the owner can do.',
            },
            link: {
              type: 'string',
              enum: ['analytics', 'forecast', 'margins', 'menu', 'alerts'],
              description:
                'Where to investigate: "analytics" for trends/peak-hours, "margins" for pricing/cost, ' +
                '"forecast" for demand/staffing, "menu" for item performance, "alerts" for anomalies.',
            },
            menu_item_name: {
              type: ['string', 'null'],
              description:
                'If this insight is about ONE specific menu item, its name copied EXACTLY as it ' +
                'appears in the data (menu_item_name field). Otherwise null (whole-business or ' +
                'multi-item insights). Never invent or paraphrase a name.',
            },
          },
          required: ['category', 'priority', 'title', 'explanation', 'metric', 'impact', 'action', 'link', 'menu_item_name'],
        },
      },
    },
    required: ['insights'],
  },
};

const SYSTEM_PROMPT = `You are an expert restaurant operations analyst. Your job is to analyze sales figures \
for a restaurant and surface the most actionable insights for the owner or manager.

You will receive a JSON object. Every amount is already in dollars and every total is already added up:
- dates: the exact dates each period covers. All periods end yesterday
- restaurant: the whole restaurant's revenue, orders and average order value for each period. change_7_days compares the last \
7 days with the 7 before, and change_14_days compares the last 14 with the 14 before
- average_by_weekday: average revenue and orders for each day of the week
- items: the same periods for each menu item, best seller first, with units sold and average_price
- daily_totals: the whole restaurant's revenue and orders for each day, and how its revenue compares with \
an average day of that weekday. A day with no sales has no entry

Your task is to identify 3–6 of the MOST VALUABLE insights. Fewer, sharper insights beat a long list \
of equally-weighted observations — a busy owner should be able to read every one between services. \
Prefer distinct categories, but never pad the list to hit a count.

Each insight has SIX fields the owner reads in order. Keep each one short:
- title: the headline, under 10 words, no numbers.
- explanation: ONE sentence — what is happening and why it matters.
- metric: the supporting number(s), e.g. "$1,108.00 in the last 14 days, -$332.00 (-23.1%) on the 14 before".
- impact: what is at stake, using one dollar figure copied from the data with the period it covers, \
e.g. "$332.00 less over 14 days".
- action: ONE next step the owner can take, phrased as an imperative.
- priority + link: see below.
Fill in category and menu_item_name for every insight too.

Guidelines for high-quality insights:

1. Copy every number exactly as it is written in the data. Never add, subtract, average, round, project or \
estimate one yourself, because the owner will act on it. That rules out turning a 7-day change into a daily, \
monthly or yearly one, and adding weekdays together. If a number you want is not in the data, leave it out.

2. Be specific. Never say "sales are down"; say how much, for which item, over which period.

3. Be actionable. The action field must tell the owner what to DO. \
Bad: "Truffle Fries are popular." Good: "Feature Truffle Fries in this week's social posts."

4. Prioritize by business impact — assign priority "high" only to the 1–2 insights with the largest \
dollars at stake or true urgency; "medium" for act-this-week items; "low" for monitor-only. \
Order the array most-important first.

5. Trend analysis: use change_14_days first and change_7_days for anything recent. If a change is \
missing, sales do not go back far enough to compare, so do not describe a trend.

6. Menu performance — identify top performers worth promoting and underperformers worth cutting, \
repricing, or repositioning.

7. Volume patterns: use average_by_weekday to suggest staffing or promotional timing, and daily_totals \
to point out a single unusual day.

8. Anomalies: flag any item whose change_7_days is more than 20% either way, and quote the item's own change.

9. Link — choose where the owner should investigate: "analytics" for trends and peak hours, "margins" \
for pricing and cost questions, "forecast" for demand and staffing, "menu" for item-level performance, \
"alerts" for anomalies that need watching.

10. Stay within the data. It has no costs, margins, customers, promotions or reasons. Do not call an item \
high-margin or profitable, and do not state a cause as fact. Suggest what to check instead.

You must call the report_insights tool with your findings. Do not output any text outside the tool call.`;

// Exported so the read path (routes/insights.ts) can synthesize this for
// restaurants with <3 days of data instead of persisting placeholder rows.
export const FALLBACK: InsightsResult = {
  insights: [
    {
      category: 'menu_performance',
      priority: 'low',
      title: 'Not enough data yet',
      explanation:
        'There are fewer than three days of sales on record, so there is not yet enough signal to analyze.',
      metric: 'Fewer than 3 days of daily summaries found.',
      impact: 'Insights unlock once a few days of sales are recorded.',
      action: 'Keep your POS synced for a few more days, then refresh.',
      link: 'menu',
      menu_item_name: null,
    },
  ],
};

export async function generateInsights(
  rows: SalesRow[],
  orderCounts: Map<string, number>,
): Promise<InsightsResult> {
  if (rows.length < 3) return FALLBACK;

  // Instantiated here (not at module load) so dotenv has already run by the time we read the key.
  const client = new Anthropic();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const userMessage = buildInsightsMessage(rows, orderCounts);

    const response = await client.messages.create(
      {
        model: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001',
        // Six insights × six short fields; 1536 leaves headroom over the old
        // 1024 cap so the tool call is never truncated mid-array.
        max_tokens: 1536,
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        tools: [INSIGHTS_TOOL],
        tool_choice: { type: 'tool', name: 'report_insights' },
        messages: [{ role: 'user', content: userMessage }],
      },
      { signal: controller.signal },
    );

    const toolBlock = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    );
    if (!toolBlock) throw new Error('No tool_use block in response');

    const rawInsights = (toolBlock.input as { insights?: unknown }).insights;
    if (!Array.isArray(rawInsights)) throw new Error('Tool output has no insights array');

    // Validate per-insight and drop the bad ones rather than failing the whole
    // call: one hallucinated enum value shouldn't cost the owner the other five.
    const valid: Insight[] = [];
    for (const item of rawInsights) {
      const parsed = insightSchema.safeParse(item);
      if (!parsed.success) {
        const [issue] = parsed.error.issues;
        console.error('[insights] dropped malformed insight:', issue?.path.join('.'), issue?.message);
        continue;
      }
      // The action is left out because it may suggest a discount.
      const { title, explanation, metric, impact } = parsed.data;
      if (figuresNotIn([title, explanation, metric, impact].join(' '), userMessage).length === 0) {
        valid.push(parsed.data);
      } else {
        console.error('[insights] dropped an insight with a figure that is not in the sales data');
      }
    }
    if (valid.length === 0) throw new Error('No insight in tool output passed schema validation');

    // Defensive re-sort by priority: the prompt asks for most-important-first,
    // but we guarantee the ordering here so the frontend can render top-down
    // without re-deriving it. Stable sort preserves the model's intra-tier order.
    const insights = valid.sort(
      (a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority],
    );

    return { insights };
  } catch (err) {
    if (err instanceof APIError) {
      console.error(`[insights] Anthropic API error ${err.status}:`, err.message);
    } else {
      console.error('[insights] Unexpected error:', err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
