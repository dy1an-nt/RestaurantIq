import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { utcDateDaysAgo } from '../lib/dates';
import { formatCents } from '../lib/formatCents';

const marketingSchema = z.object({
  captions: z.array(z.string()).min(1),
  hashtags: z.array(z.string()),
  promoIdeas: z.array(z.object({ title: z.string(), description: z.string() })),
});

export type MarketingResult = z.infer<typeof marketingSchema>;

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
        description: 'Three to five platform-appropriate social captions',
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
- Write 3 to 5 captions, each a different idea.
- Captions must be ready to post as-is, not templates with [PLACEHOLDER] blanks.
- Match the exact tone and platform provided in the user message — a TikTok caption sounds nothing like a Facebook post.
- Promo ideas must be concrete and executable: specify a discount amount, bundle pairing, day of week, or time window. Never say "run a promotion" without specifying exactly what it is.
- Hashtags should be a mix of broad reach (#foodie) and niche/local tags relevant to the item's category and tone.
- Customers see these captions, so state only what you are given: the item's name, category and price. You have not been told its ingredients, how it is made, how long it takes, portion size, awards, or whether it is new, popular, back on the menu, limited or nearly sold out. Guessing is harmful even when it is how the dish is usually made, because a customer with an allergy may rely on it. For a Margherita Pizza, "fresh basil and a wood-fired crust" is not allowed, and "pizza night, sorted" is. Write about the craving, the moment or the occasion instead.
- The sales trend and alerts are private and only for choosing promo ideas: build on an item that is trending up, and give people a new reason to order one that is trending down. Write captions as if you had not seen them, so never say the item is back, a favorite, or ordered by more and more people.
- A promo idea may set a discount or bundle, but never state the price of anything except this item.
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

  const trend = salesTrend(summaries);

  const alertLines =
    alerts.length > 0
      ? alerts.map((a) => `- ${a.title}: ${a.message}`).join('\n')
      : '- None';

  const userMessage = `Item: ${item.name} (${item.category})
Price: ${formatCents(item.price_cents)}
Tone: ${tone}
Platform: ${platform}

For promo ideas only, never for captions
Sales trend: ${trend}
Recent alerts:
${alertLines}`;

  const client = getAnthropicClient();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const generate = async () => {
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
      return marketingSchema.safeParse(toolBlock?.input);
    };

    // Now and then the model sends the captions as one string, which would break
    // the page. A second try almost always comes back right.
    let result = await generate();
    if (!result.success) result = await generate();
    if (!result.success) throw new Error('Marketing copy did not match the expected shape');
    return result.data;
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
