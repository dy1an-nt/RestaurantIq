import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../components/auth/AuthContext';
import {
  listConversations, createConversation, getMessages,
  sendMessage, renameConversation, deleteConversation,
  Conversation, ChatMessage, ChatUsage,
} from '../lib/chatApi';
import MessageThread from '../components/chat/MessageThread';
import Composer from '../components/chat/Composer';
import DailyCapBanner from '../components/chat/DailyCapBanner';
import Icon from '../components/Icons';

export default function Chat() {
  const { session, isDemo } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingConvs, setLoadingConvs] = useState(true);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState('');
  const [usage, setUsage] = useState<ChatUsage | null>(null);

  const loadConversations = useCallback(async () => {
    if (!session) return;
    try {
      const convs = await listConversations();
      setConversations(convs);
    } catch {
      // silent
    } finally {
      setLoadingConvs(false);
    }
  }, [session]);

  useEffect(() => {
    let cancelled = false;
    if (session) {
      listConversations()
        .then((c) => { if (!cancelled) { setConversations(c); setLoadingConvs(false); } })
        .catch(() => { if (!cancelled) setLoadingConvs(false); });
    }
    return () => { cancelled = true; };
  }, [session]);

  // The demo holds one saved conversation. Open it, since visitors can't start one.
  const demoConversationId = isDemo ? conversations[0]?.id : undefined;
  useEffect(() => {
    if (!demoConversationId) return;
    let cancelled = false;
    setActiveId(demoConversationId);
    getMessages(demoConversationId)
      .then(({ messages: msgs }) => { if (!cancelled) setMessages(msgs); })
      .catch(() => { if (!cancelled) setError('Failed to load messages'); });
    return () => { cancelled = true; };
  }, [demoConversationId]);

  async function selectConversation(id: string) {
    if (!session) return;
    setActiveId(id);
    setLoadingMsgs(true);
    setError(null);
    try {
      const { messages: msgs } = await getMessages(id);
      setMessages(msgs);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load messages');
    } finally {
      setLoadingMsgs(false);
    }
  }

  async function handleNewChat() {
    if (!session) return;
    try {
      const conv = await createConversation();
      await loadConversations();
      await selectConversation(conv.id);
    } catch {
      setError('Failed to create conversation');
    }
  }

  async function handleSend(content: string) {
    if (!session || !activeId) return;
    setSending(true);
    setError(null);
    try {
      const { message, usage: latestUsage } = await sendMessage(activeId, content);
      setMessages((prev) => [...prev, { id: `user-${Date.now()}`, role: 'user', content, context_meta: {}, created_at: new Date().toISOString() }, message]);
      setUsage(latestUsage);
      await loadConversations();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  }

  async function handleDelete(id: string) {
    if (!session || !confirm('Delete this conversation?')) return;
    try {
      await deleteConversation(id);
      if (activeId === id) { setActiveId(null); setMessages([]); }
      await loadConversations();
    } catch {
      setError('Failed to delete conversation');
    }
  }

  async function saveTitle(id: string) {
    if (!session || !titleInput.trim()) { setEditingTitle(null); return; }
    try {
      await renameConversation(id, titleInput.trim());
      await loadConversations();
    } catch {
      // ignore
    } finally {
      setEditingTitle(null);
    }
  }

  const capHit = usage !== null && usage.messages_today >= usage.daily_cap;
  const activeConv = conversations.find((c) => c.id === activeId);

  function relativeTime(iso: string) {
    const diff = Date.now() - new Date(iso).getTime();
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  return (
    <div className="flex flex-col lg:flex-row lg:h-[calc(100vh-200px)] lg:min-h-[480px] gap-4">
      {/* Sidebar */}
      <div className="lg:w-64 max-h-60 lg:max-h-none flex-shrink-0 flex flex-col bg-surface rounded-lg shadow-panel overflow-hidden">
        <div className="p-3 border-b border-line-2">
          <button
            onClick={handleNewChat}
            disabled={isDemo}
            className="w-full disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 px-3 py-2 rounded-md bg-navy-700 text-white text-sm font-medium hover:bg-navy-800 transition-colors"
          >
            <Icon name="chat" size={16} />
            New Chat
          </button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {loadingConvs ? (
            <div className="p-4 space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-10 bg-navy-50 rounded-md animate-pulse" />
              ))}
            </div>
          ) : conversations.length === 0 ? (
            <p className="p-4 text-xs text-ink-3 text-center">
              No conversations yet. Start a new chat.
            </p>
          ) : (
            <ul className="p-2 space-y-0.5">
              {conversations.map((conv) => (
                <li
                  key={conv.id}
                  className={`flex items-center rounded-md transition-colors ${
                    activeId === conv.id ? 'bg-navy-50 text-navy-700' : 'hover:bg-canvas text-ink-2'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectConversation(conv.id)}
                    aria-current={activeId === conv.id ? 'true' : undefined}
                    className="flex-1 min-w-0 rounded-md px-3 py-2 text-left"
                  >
                    <span className="block text-sm font-medium truncate">{conv.title}</span>
                    <span className="block text-xs text-ink-3 mt-0.5">{relativeTime(conv.updated_at)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(conv.id)}
                    className="flex-shrink-0 mr-1 p-2 rounded text-ink-3 hover:text-neg transition-colors"
                    aria-label={`Delete ${conv.title}`}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Main area */}
      <div className="flex-1 min-h-[480px] lg:min-h-0 flex flex-col bg-surface rounded-lg shadow-panel overflow-hidden min-w-0">
        {!activeId ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
            <Icon name="chat" size={24} className="text-navy-200 mb-3" />
            <p className="text-sm text-ink-3">Select a conversation or start a new one</p>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="flex items-center gap-2 px-4 py-3 border-b border-line-2">
              {editingTitle === activeId ? (
                <input
                  autoFocus
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  onBlur={() => saveTitle(activeId)}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveTitle(activeId); if (e.key === 'Escape') setEditingTitle(null); }}
                  className="flex-1 text-sm font-semibold border-b border-navy-500 focus:outline-none bg-transparent"
                  maxLength={120}
                />
              ) : (
                <button
                  onClick={() => { setEditingTitle(activeId); setTitleInput(activeConv?.title ?? ''); }}
                  className="flex-1 text-left text-sm font-semibold text-ink truncate hover:text-navy-700 transition-colors"
                >
                  {activeConv?.title ?? 'Conversation'}
                </button>
              )}
            </div>

            {!isDemo && <DailyCapBanner latest={usage} />}

            {error && (
              <div className="mx-4 mt-2 px-3 py-2 rounded-md bg-neg-bg text-xs text-neg">{error}</div>
            )}

            {loadingMsgs ? (
              <div className="flex-1 flex items-center justify-center">
                <p className="text-sm text-ink-3">Loading…</p>
              </div>
            ) : (
              <MessageThread messages={messages} isLoading={sending} />
            )}

            <Composer
              onSend={handleSend}
              disabled={isDemo || sending || capHit || loadingMsgs}
              placeholder={isDemo ? 'This is a saved example. Create an account to ask your own questions.' : undefined}
            />
          </>
        )}
      </div>
    </div>
  );
}
