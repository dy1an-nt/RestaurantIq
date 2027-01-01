import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { utcDateDaysAgo } from '../lib/dates';

export interface MarketingResult {
  captions: string[];
  hashtags: string[];
  promoIdeas: Array<{ title: string; description: string }>;
}

function getAnthropicClient(): Anthropic {
  return new Anthropic();
}

const MARKETING_TOOL: Anthropic.Tool = {
  name: 'generate_marketing_copy',
  description:
    'Generate social media captions, hashtags, and promo ideas for a restaurant menu item.',
  input_schema: {
    type: 'object' as const,
    properties: {
      captions: {
        type: 'array',
        minItems: 3,
        maxItems: 5,
        items: { type: 'string' },
        description: 'Platform-appropriate social captions',
      },
      hashtags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Relevant hashtags without the # symbol',
      },
      promoIdeas: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            description: { type: 'string' },
          },
          required: ['title', 'description'],
        },
      },
    },
    required: ['captions', 'hashtags', 'promoIdeas'],
  },
};

const SYSTEM_PROMPT = `You are a social media copywriter for independent restaurant owners. \
Your job is to generate ready-to-post marketing content grounded in real menu item data.

Rules:
- Write content that sounds natural, platform-specific, and on-brand — not generic AI copy.
- Never use tired phrases like "Indulge in...", "Savor the...", or "Treat yourself to...".
- Captions must be ready to post as-is, not templates with [PLACEHOLDER] blanks.
- Match the exact tone and platform provided in the user message — a TikTok caption sounds nothing like a Facebook post.
- Promo ideas must be concrete and executable: specify a discount amount, bundle pairing, day of week, or time window. Never say "run a promotion" without specifying exactly what it is.
- Hashtags should be a mix of broad reach (#foodie) and niche/local tags relevant to the item's category and tone.
- If performance data shows the item is trending up, write with momentum. If trending down, lean into urgency or a relaunch angle.
- Keep captions concise for Twitter/TikTok, longer and storytelling-oriented for Facebook/general.

You must call the generate_marketing_copy tool with your output. Do not output any text outside the tool call.`;

/**
 * The last 14 full days of sales against the 14 before. Today is left out
 * because its sales are still coming in. Split by date, not by row, because a
 * day with no sales has no row. A new item has no trend yet: its earlier period
 * is short or empty, which would always read as growth in the owner's captions.
 */
function salesTrend(
  summaries: Array<{ date: string; total_revenue_cents: number }>,
): 'flat' | 'trending up' | 'trending down' | 'not enough history' {
  const now = new Date();
  const today = utcDateDaysAgo(0, now);
  const recentFrom = utcDateDaysAgo(14, now);
  const priorFrom = utcDateDaysAgo(28, now);
  if (!summaries.some((s) => s.date <= priorFrom)) return 'not enough history';

  let recent = 0;
  let prior = 0;
  for (const s of summaries) {
    if (s.date >= recentFrom && s.date < today) recent += s.total_revenue_cents;
    else if (s.date >= priorFrom && s.date < recentFrom) prior += s.total_revenue_cents;
  }
  if (recent > prior * 1.05) return 'trending up';
  if (recent < prior * 0.95) return 'trending down';
  return 'flat';
}

export async function generateMarketingCopy(params: {
  item: { name: string; category: string; price_cents: number };
  tone: string;
  platform: string;
  summaries: Array<{
    date: string;
    total_quantity: number;
    total_revenue_cents: number;
    total_orders: number;
  }>;
  alerts: Array<{ type: string; severity: string; title: string; message: string }>;
}): Promise<MarketingResult> {
  const { item, tone, platform, summaries, alerts } = params;

  const totalOrders = summaries.reduce((sum, s) => sum + s.total_orders, 0);
  const totalRevenueCents = summaries.reduce((sum, s) => sum + s.total_revenue_cents, 0);

  const trend = salesTrend(summaries);

  const priceInDollars = (item.price_cents / 100).toFixed(2);
  const revenueInDollars = (totalRevenueCents / 100).toFixed(2);

  const alertLines =
    alerts.length > 0
      ? alerts.map((a) => `- ${a.title}: ${a.message}`).join('\n')
      : '- None';

  const userMessage = `Item: ${item.name} (${item.category})
Price: $${priceInDollars}
Tone: ${tone}
Platform: ${platform}

Performance (last 30 days):
- Total orders: ${totalOrders}
- Total revenue: $${revenueInDollars}
- Sales trend: ${trend}

Recent alerts:
${alertLines}`;

  const client = getAnthropicClient();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const response = await client.messages.create(
      {
        model: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
        ],
        tools: [MARKETING_TOOL],
        tool_choice: { type: 'tool', name: 'generate_marketing_copy' },
        messages: [{ role: 'user', content: userMessage }],
      },
      { signal: controller.signal },
    );

    const toolBlock = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    );
    if (!toolBlock) throw new Error('No tool_use block in response');

    return toolBlock.input as MarketingResult;
  } catch (err) {
    if (err instanceof APIError) {
      console.error(`[marketing] Anthropic API error ${err.status}:`, err.message);
    } else {
      console.error('[marketing] Unexpected error:', err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
