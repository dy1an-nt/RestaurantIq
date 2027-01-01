/**
 * HTTP-level tests for the conversation list counts and for saving a chat
 * exchange. Claude and the data context are mocked. The database is the
 * in-memory fake.
 */
jest.mock('../../db', () => {
  const { createFakeSupabase: make } = require('../../services/ingestion/__tests__/fakeSupabase');
  return { supabase: make() };
});

jest.mock('../../middleware/rateLimit', () => ({
  createAiRateLimiter:
    () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock('../../services/chatDataContextBuilder', () => ({
  buildChatContext: async () => ({
    context: {},
    meta: { daysWithData: 30 },
    totalFor: (ranges: object[], itemName?: string) =>
      itemName === 'Lasagna' ? { error: 'No such item.' } : ranges.map((range) => ({ ...range, revenue: '$3,627.95' })),
  }),
}));

const createMessageMock = jest.fn();
jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn(() => ({ messages: { create: (...args: any[]) => createMessageMock(...args) } })),
  APIError: class APIError extends Error {},
}));

delete process.env.SUPABASE_URL;
process.env.SUPABASE_JWT_SECRET = 'test-secret';

import 'express-async-errors';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { supabase } from '../../db';
import { errorHandler } from '../../middleware/errorHandler';
import chatRouter from '../chat';

const fake = supabase as any;

const app = express();
app.use(express.json());
app.use('/api/chat', chatRouter);
app.use(errorHandler);

const asA = {
  Authorization: `Bearer ${jwt.sign({ sub: 'user-a' }, 'test-secret', { audience: 'authenticated', expiresIn: '1h' })}`,
};

/** ISO timestamp `n` seconds into a fixed day. */
const at = (n: number): string => new Date(Date.UTC(2026, 6, 1) + n * 1000).toISOString();

const conversation = (id: string, restaurantId: string, n = 0) => ({
  id,
  restaurant_id: restaurantId,
  title: id,
  created_at: at(n),
  updated_at: at(n),
});

beforeEach(() => {
  fake.__reset();
  fake.__seed('restaurants', [
    { id: 'rest-a', user_id: 'user-a', name: 'A Diner' },
    { id: 'rest-b', user_id: 'user-b', name: 'B Bistro' },
  ]);
  createMessageMock.mockReset().mockResolvedValue({
    content: [{ type: 'tool_use', input: { answer: 'Fries sell best.' } }],
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

/** PostgREST returns at most 1,000 rows from a table read and reports no error. */
const capMessageReads = () => {
  const realFrom = fake.from;
  jest.spyOn(fake, 'from').mockImplementation((...args: any[]) => {
    const query = realFrom(...args);
    return args[0] === 'chat_messages' ? query.limit(1000) : query;
  });
};

describe('GET /api/chat/conversations', () => {
  it('counts every message when there are more than 1,000', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `conv-${i}`);
    fake.__seed('chat_conversations', [
      ...ids.map((id, i) => conversation(id, 'rest-a', i)),
      conversation('conv-b', 'rest-b', 100),
    ]);
    fake.__seed(
      'chat_messages',
      ids.flatMap((id) =>
        Array.from({ length: 25 }, () => ({ conversation_id: id, restaurant_id: 'rest-a', role: 'user' })),
      ),
    );
    capMessageReads();

    const res = await request(app).get('/api/chat/conversations').set(asA);

    expect(res.status).toBe(200);
    expect(res.body.error).toBeNull();
    const list = res.body.data.conversations;
    expect(list.map((c: any) => c.id)).toEqual([...ids].reverse());
    expect(list.filter((c: any) => c.message_count !== 25)).toHaveLength(0);
    expect(Object.keys(list[0]).sort()).toEqual(
      ['created_at', 'id', 'message_count', 'title', 'updated_at'],
    );
  });

  it('reports a failed read instead of showing zero messages', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    const failure = { data: null, error: { message: 'read failed' } };
    const realFrom = fake.from;
    jest.spyOn(fake, 'from').mockImplementation((...args: any[]) =>
      args[0] === 'chat_messages' ? { select: () => ({ in: async () => failure }) } : realFrom(...args),
    );
    jest.spyOn(fake, 'rpc').mockResolvedValue(failure);

    const res = await request(app).get('/api/chat/conversations').set(asA);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ data: null, error: 'Failed to fetch conversations' });
  });
});

describe('POST /api/chat/conversations/:id/messages', () => {
  const send = (id: string) =>
    request(app).post(`/api/chat/conversations/${id}/messages`).set(asA).send({ content: 'What sells?' });

  it('saves the question before the reply and returns the reply', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);

    const res = await send('conv-a');

    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data.message).sort()).toEqual(
      ['content', 'context_meta', 'created_at', 'id', 'role'],
    );
    expect(res.body.data.message.content).toBe('Fries sell best.');
    const saved = fake.__rows('chat_messages');
    expect(saved.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    expect(saved[0].content).toBe('What sells?');
  });

  it('gives Claude a total it asks for, and saves only the final answer', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    const range = { from: '2026-12-24', to: '2026-12-26' };
    createMessageMock
      .mockResolvedValueOnce({
        content: [{ type: 'tool_use', id: 'call-1', name: 'total_sales', input: { ranges: [range] } }],
        usage: { input_tokens: 10, output_tokens: 1 },
      })
      .mockResolvedValueOnce({
        content: [{ type: 'tool_use', id: 'call-2', name: 'answer_question', input: { answer: 'You made $3,627.95.' } }],
        usage: { input_tokens: 20, output_tokens: 2 },
      });

    const res = await send('conv-a');

    expect(res.status).toBe(200);
    expect(res.body.data.message.content).toBe('You made $3,627.95.');
    const second = createMessageMock.mock.lastCall[0];
    const [result] = second.messages[second.messages.length - 1].content;
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'call-1' });
    expect(JSON.parse(result.content)).toEqual([{ ...range, revenue: '$3,627.95' }]);
    const saved = fake.__rows('chat_messages');
    expect(saved).toHaveLength(2);
    expect(saved[1]).toMatchObject({ input_tokens: 30, output_tokens: 3 });
  });

  it('makes Claude answer after three totals', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    const before = createMessageMock.mock.calls.length;
    createMessageMock.mockImplementation(async (body: any) => ({
      content: [
        body.tool_choice.type === 'any'
          ? { type: 'tool_use', id: 'call', name: 'total_sales', input: { ranges: [] } }
          : { type: 'tool_use', id: 'call', name: body.tool_choice.name, input: { answer: 'Done.' } },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    }));

    const res = await send('conv-a');

    expect(res.body.data.message.content).toBe('Done.');
    expect(createMessageMock.mock.calls.length - before).toBe(4);
  });

  it('sends back an answer with a made-up figure, and saves the corrected one', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    const answer = (text: string) => ({
      content: [{ type: 'tool_use', id: text, name: 'answer_question', input: { answer: text } }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    // An earlier answer is not proof of a figure, and neither is having just been told it is wrong.
    fake.__seed('chat_messages', [
      { id: 'm1', restaurant_id: 'rest-a', conversation_id: 'conv-a', role: 'assistant', content: '$262.00', created_at: at(1) },
    ]);
    createMessageMock
      .mockResolvedValueOnce(answer('Fries made $262.00.'))
      .mockResolvedValueOnce(answer('They made $262.00.'))
      .mockResolvedValueOnce(answer('Fries sold well.'));

    const res = await send('conv-a');

    expect(res.body.data.message.content).toBe('Fries sold well.');
    const { messages } = createMessageMock.mock.lastCall[0];
    expect(messages[messages.length - 1].content[0].content).toContain('not in the data: $262.00');
  });

  it('lets Claude correct a request it got wrong', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    createMessageMock.mockResolvedValueOnce({
      content: [{ type: 'tool_use', id: 'call-1', name: 'total_sales', input: { ranges: '[{"from":"2026-12-24"}]' } }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });

    expect((await send('conv-a')).status).toBe(200);
    const { messages } = createMessageMock.mock.lastCall[0];
    expect(messages[messages.length - 1].content[0].content).toContain('error');
  });

  it('tells Claude when the item it asks about has no sales', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    createMessageMock.mockResolvedValueOnce({
      content: [
        {
          type: 'tool_use',
          id: 'call-1',
          name: 'total_sales',
          input: { ranges: [{ from: '2026-12-24', to: '2026-12-26' }], item_name: 'Lasagna' },
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    });

    expect((await send('conv-a')).status).toBe(200);
    const { messages } = createMessageMock.mock.lastCall[0];
    expect(messages[messages.length - 1].content[0].content).toBe('{"error":"No such item."}');
  });

  it('saves nothing when the exchange cannot be saved', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    const failure = { data: null, error: { message: 'write failed' } };
    // Fails the reply, the second of the two rows.
    const realFrom = fake.from;
    jest.spyOn(fake, 'from').mockImplementation((...args: any[]) => {
      const query = realFrom(...args);
      if (args[0] !== 'chat_messages') return query;
      const insert = query.insert.bind(query);
      query.insert = (row: any) =>
        row.role === 'assistant' ? { select: () => ({ single: async () => failure }) } : insert(row);
      return query;
    });
    jest.spyOn(fake, 'rpc').mockResolvedValue(failure);

    const res = await send('conv-a');

    expect(res.status).toBe(502);
    expect(res.body.data).toBeNull();
    expect(fake.__rows('chat_messages')).toHaveLength(0);
  });

  it('404s when the conversation is deleted while Claude is answering', async () => {
    fake.__seed('chat_conversations', [conversation('conv-a', 'rest-a')]);
    createMessageMock.mockImplementation(async () => {
      await fake.from('chat_conversations').delete().eq('id', 'conv-a');
      return {
        content: [{ type: 'tool_use', input: { answer: 'late' } }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    });

    const res = await send('conv-a');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ data: null, error: 'Conversation not found' });
    expect(fake.__rows('chat_messages')).toHaveLength(0);
  });
});
