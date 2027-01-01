import Anthropic, { APIError } from '@anthropic-ai/sdk';
import { z } from 'zod';
import { supabase } from '../db';
import { buildChatContext, ChatContextMeta } from './chatDataContextBuilder';
import { figuresNotIn } from './figuresNotIn';
import { CHAT_SYSTEM_PROMPT, ANSWER_QUESTION_TOOL, TOTAL_SALES_TOOL } from './chatPrompt';

/** Calls to Claude for one question. The last one has to answer, so it cannot run on. */
const MAX_CALLS = 4;

const totalSalesInput = z.object({
  ranges: z.array(z.object({ from: z.string(), to: z.string() })),
  item_name: z.string().nullish(),
});

interface AssistantMessage {
  id: string;
  role: 'assistant';
  content: string;
  context_meta: ChatContextMeta;
  created_at: string;
}

interface SendMessageResult {
  assistantMessage: AssistantMessage;
  usage: { messages_today: number; daily_cap: number };
}

export async function sendMessage(
  restaurantId: string,
  restaurantName: string,
  conversationId: string,
  userContent: string,
): Promise<SendMessageResult> {
  // Load last 8 messages for context (verify conversation belongs to this restaurant)
  const { data: conv, error: convErr } = await supabase
    .from('chat_conversations')
    .select('id, restaurant_id')
    .eq('id', conversationId)
    .eq('restaurant_id', restaurantId)
    .maybeSingle();

  if (convErr || !conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });

  const { data: history } = await supabase
    .from('chat_messages')
    .select('role, content')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(8);

  const recentHistory = (history ?? []).reverse();

  // Build data context
  const { context, meta, totalFor } = await buildChatContext(restaurantId, restaurantName);

  const question = `Restaurant data:\n${JSON.stringify(context, null, 2)}\n\nQuestion: ${userContent}`;
  // What an answer may quote figures from. Earlier answers are left out, because they may be wrong.
  const given = [question, ...recentHistory.filter((m) => m.role === 'user').map((m) => m.content)];

  // Compose Claude messages: history + new user message with data context
  const claudeMessages: Anthropic.MessageParam[] = [
    ...recentHistory.map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    })),
    { role: 'user' as const, content: question },
  ];

  const client = new Anthropic();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  let answerText: string;
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    const ask = async (toolChoice: Anthropic.ToolChoice): Promise<Anthropic.ToolUseBlock> => {
      const response = await client.messages.create(
        {
          model: process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5-20251001',
          max_tokens: 1024,
          system: [{ type: 'text', text: CHAT_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
          tools: [TOTAL_SALES_TOOL, ANSWER_QUESTION_TOOL],
          tool_choice: toolChoice,
          messages: claudeMessages,
        },
        { signal: controller.signal },
      );
      inputTokens += response.usage.input_tokens;
      outputTokens += response.usage.output_tokens;

      const toolBlock = response.content.find(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      if (!toolBlock) throw new Error('No tool_use block in response');
      return toolBlock;
    };

    for (let call = 1; ; call++) {
      const isLast = call === MAX_CALLS;
      const toolBlock = await ask(
        isLast
          ? { type: 'tool', name: ANSWER_QUESTION_TOOL.name }
          : { type: 'any', disable_parallel_tool_use: true },
      );

      let result: string;
      if (toolBlock.name === TOTAL_SALES_TOOL.name) {
        const input = totalSalesInput.safeParse(toolBlock.input);
        result = JSON.stringify(
          input.success
            ? totalFor(input.data.ranges, input.data.item_name ?? undefined)
            : { error: 'ranges must be a list of { from, to } dates.' },
        );
        given.push(result);
      } else {
        answerText = (toolBlock.input as { answer: string }).answer;
        const unknown = figuresNotIn(answerText ?? '', given.join('\n'));
        if (isLast || unknown.length === 0) break;
        result =
          `The owner has not seen this answer yet. These figures are not in the data: ${unknown.join(', ')}. ` +
          'Get them from total_sales, or answer again without them. Do not mention this correction.';
      }

      claudeMessages.push(
        { role: 'assistant', content: [toolBlock] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolBlock.id, content: result }] },
      );
    }
  } catch (err) {
    if (err instanceof APIError) {
      console.error(`[chat] Anthropic API error ${err.status}:`, err.message);
    } else {
      console.error('[chat] Unexpected error:', err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  // Both messages are saved together or not at all.
  const { data: reply, error: saveErr } = await supabase.rpc('save_chat_exchange', {
    p_restaurant_id: restaurantId,
    p_conversation_id: conversationId,
    p_user_content: userContent,
    p_assistant_content: answerText,
    p_context_meta: meta,
    p_input_tokens: inputTokens,
    p_output_tokens: outputTokens,
  });

  if (saveErr) throw new Error(`Failed to save chat exchange: ${saveErr.message}`);
  // The conversation was deleted while Claude was answering.
  if (!reply) throw Object.assign(new Error('Conversation not found'), { status: 404 });

  // Count today's user messages for usage
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);

  const { count } = await supabase
    .from('chat_messages')
    .select('id', { count: 'exact', head: true })
    .eq('restaurant_id', restaurantId)
    .eq('role', 'user')
    .gte('created_at', midnight.toISOString());

  const daily_cap = parseInt(process.env.CHAT_DAILY_MESSAGE_CAP ?? '50', 10);

  return {
    assistantMessage: reply as AssistantMessage,
    usage: { messages_today: count ?? 0, daily_cap },
  };
}
