/**
 * The chat and insight SQL functions (migration 035), answered from the
 * in-memory fake's own tables so the routes can be tested without a database.
 * The SQL itself is tested in chatInsightFunctions.dbtest.ts.
 */
type Row = Record<string, any>;
type Tables = Record<string, Row[]>;

const rows = (tables: Tables, name: string): Row[] => (tables[name] ??= []);

export const fakeChatRpcs: Record<string, (tables: Tables, args: Row) => unknown> = {
  list_chat_conversations: (tables, { p_restaurant_id }) =>
    rows(tables, 'chat_conversations')
      .filter((c) => c.restaurant_id === p_restaurant_id)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .map(({ id, title, created_at, updated_at }) => ({
        id,
        title,
        created_at,
        updated_at,
        message_count: rows(tables, 'chat_messages').filter((m) => m.conversation_id === id).length,
      })),

  save_chat_exchange: (tables, args) => {
    const conversation = rows(tables, 'chat_conversations').find(
      (c) => c.id === args.p_conversation_id && c.restaurant_id === args.p_restaurant_id,
    );
    if (!conversation) return null;

    const now = Date.now();
    const base = { conversation_id: args.p_conversation_id, restaurant_id: args.p_restaurant_id };
    const messages = rows(tables, 'chat_messages');
    messages.push({
      ...base,
      id: `msg-${messages.length + 1}`,
      role: 'user',
      content: args.p_user_content,
      context_meta: {},
      created_at: new Date(now).toISOString(),
    });
    const reply = {
      id: `msg-${messages.length + 1}`,
      role: 'assistant',
      content: args.p_assistant_content,
      context_meta: args.p_context_meta,
      created_at: new Date(now + 1).toISOString(),
    };
    messages.push({
      ...base,
      ...reply,
      input_tokens: args.p_input_tokens,
      output_tokens: args.p_output_tokens,
    });
    conversation.updated_at = reply.created_at;
    return reply;
  },

  set_insight_status: (tables, { p_restaurant_id, p_insight_id, p_status }) => {
    const insight = rows(tables, 'insights').find(
      (i) => i.id === p_insight_id && i.restaurant_id === p_restaurant_id,
    );
    if (!insight) return null;

    insight.status = p_status;
    insight.resolved_at = p_status === 'active' ? null : new Date().toISOString();
    rows(tables, 'insight_events').push({
      restaurant_id: p_restaurant_id,
      insight_id: p_insight_id,
      event: p_status === 'active' ? 'reactivated' : p_status,
    });
    const { id, status, priority, title, resolved_at } = insight;
    return { id, status, priority, title, resolved_at };
  },
};
