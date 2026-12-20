import { apiJson } from './api';

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  context_meta: {
    summaries_count?: number;
    orders_count?: number;
    menu_items_count?: number;
    date_range?: { from: string; to: string };
  };
  created_at: string;
}

export interface ChatUsage {
  messages_today: number;
  daily_cap: number;
  resets_at: string;
}

export async function listConversations(): Promise<Conversation[]> {
  const data = await apiJson<{ conversations: Conversation[] }>('/api/chat/conversations');
  return data.conversations;
}

export async function createConversation(title?: string): Promise<Conversation> {
  const data = await apiJson<{ conversation: Conversation }>('/api/chat/conversations', {
    method: 'POST',
    body: JSON.stringify({ title }),
  });
  return data.conversation;
}

export function getMessages(
  conversationId: string,
): Promise<{ conversation: Conversation; messages: ChatMessage[] }> {
  return apiJson(`/api/chat/conversations/${conversationId}/messages`);
}

export function sendMessage(
  conversationId: string,
  content: string,
): Promise<{ message: ChatMessage; usage: ChatUsage }> {
  return apiJson(`/api/chat/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content }),
  });
}

export async function renameConversation(
  conversationId: string,
  title: string,
): Promise<Conversation> {
  const data = await apiJson<{ conversation: Conversation }>(
    `/api/chat/conversations/${conversationId}`,
    { method: 'PATCH', body: JSON.stringify({ title }) },
  );
  return data.conversation;
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await apiJson<{ deleted: boolean }>(`/api/chat/conversations/${conversationId}`, {
    method: 'DELETE',
  });
}

export function getChatUsage(): Promise<ChatUsage> {
  return apiJson('/api/chat/usage');
}
