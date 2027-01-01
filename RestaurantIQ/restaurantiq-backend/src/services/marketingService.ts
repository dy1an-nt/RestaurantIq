import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { utcDateDaysAgo } from '../lib/dates';
import { formatCents } from '../lib/formatCents';

const marketingSchema = z.object({
  captions: z.array(z.string()).min(1),
  // A hashtag ends at the first space or punctuation mark, so "comfort food" would post as #comfort.
  hashtags: z
    .array(z.string())
    .transform((tags) => tags.map((t) => t.replace(/[^\p{L}\p{M}\p{N}_]/gu, '')).filter(Boolean)),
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
        description: 'Relevant hashtags without the # symbol, each one word, e.g. "comfortfood"',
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
- Promo ideas must be concrete and executable: specify the discount, the item it is paired with, the day of the week, or the time window. Never say "run a promotion" without specifying exactly what it is.
- Hashtags should be a mix of broad reach (#foodie) and niche/local tags relevant to the item's category and tone.
- Customers see these captions, so state only what you are given: the item's name, category and price. You have not been told its ingredients, how it is made, how it tastes, looks or feels to eat (so no "crispy", "tangy", "golden" or "juicy"), how long it takes (so no "ready in minutes"), portion size, awards, or whether it is new, popular, back on the menu, limited or nearly sold out. Guessing is harmful even when it is how the dish is usually made, because a customer with an allergy may rely on it. For a Margherita Pizza, "fresh basil and a wood-fired crust" is not allowed, and "pizza night, sorted" is. Write about the craving, the moment or the occasion instead. The restaurant makes the dish, so never write as if the customer cooks it.
- The sales trend and alerts are private and only for choosing promo ideas: build on an item that is trending up, and give people a new reason to order one that is trending down. Write captions as if you had not seen them, so never say the item is back, a favorite, or ordered by more and more people.
- The rest of the menu lists everything else the restaurant sells. A promo idea may pair this item only with items on that list, using their exact names. Never offer a side, sauce, drink or dish that is not on it, because the restaurant may not have it. If nothing on the list fits, promote this item by itself.
- You have not been told what the other items cost, so give every deal as money or a percentage off, such as "$3 off when ordered with Iced Tea". Never give a total for a bundle, a price for another item, or what a deal saves compared with ordering separately, because a guess can cost more than the two items do. You have not been told which days or hours are busy or slow, so do not claim any are.
- Keep captions concise for Twitter/TikTok, longer and storytelling-oriented for Facebook/general.

You must call the generate_marketing_copy tool with your output. Do not output any text outside the tool call.`;

/**
 * True when an idea quotes no dollar amount above the item's own price. A higher
 * one is a bundle total or another item's price, which the model was not given and
 * gets wrong, sometimes asking for more than the two items cost. An amount off is
 * the discount itself, so its size does not matter.
 */
const quotesOnlyThisItem = (idea: { title: string; description: string }, priceCents: number): boolean =>
  Array.from(`${idea.title} ${idea.description}`.matchAll(/\$([\d,]+(?:\.\d+)?)(?![\d.,]*\d| off\b)/gi)).every(
    ([, dollars]) => Math.round(parseFloat(dollars.replace(/,/g, '')) * 100) <= priceCents,
  );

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
  /** Names of the other items on the menu, for promo ideas that pair two items. */
  otherItems: string[];
}): Promise<MarketingResult> {
  const { item, tone, platform, summaries, alerts, otherItems } = params;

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
${alertLines}
Rest of the menu: ${otherItems.join(', ') || 'nothing else'}`;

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
      const parsed = marketingSchema.safeParse(toolBlock?.input);
      if (!parsed.success) return null;
      // An item priced at the till has a price of 0, so there is nothing to compare with.
      const promoIdeas = parsed.data.promoIdeas.filter(
        (idea) => item.price_cents <= 0 || quotesOnlyThisItem(idea, item.price_cents),
      );
      return { ...parsed.data, promoIdeas };
    };

    // Now and then the model sends the captions as one string, which would break
    // the page. A second try almost always comes back right.
    let result = await generate();
    if (!result?.promoIdeas.length) {
      const first = result;
      // The first captions are still good if only the promo ideas were dropped.
      result = await generate().catch((err) => {
        if (first) return first;
        throw err;
      });
      result ??= first;
    }
    if (!result) throw new Error('Marketing copy did not match the expected shape');
    return result;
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
