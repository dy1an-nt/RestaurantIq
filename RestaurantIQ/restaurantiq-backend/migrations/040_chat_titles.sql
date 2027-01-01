-- 040_chat_titles.sql
-- Name a conversation after its first question.
--
-- Every conversation kept the default title, 'New conversation', until the owner
-- renamed it, so the list on the chat page could not tell them apart.
-- save_chat_exchange now replaces the default title with the question, on one
-- line and at most 80 characters. A title the owner chose is kept. Nothing else
-- in the function changes from 035.
--
-- Existing data
-- -------------
-- Conversations that still have the default title get their first question.
-- updated_at is left alone, so the list keeps its order. Conversations with no
-- messages are named when the first one is saved.
--
-- Locking
-- -------
-- Locks only the conversations it renames.
--
-- Deploy order: independent of the backend. The function takes and returns the
-- same values.
--
-- Rollback
-- --------
-- In a new numbered migration, create save_chat_exchange again as in 035. Titles
-- already set can stay.
--
-- Idempotent.

BEGIN;

-- Returns the saved reply.
CREATE OR REPLACE FUNCTION public.save_chat_exchange(
  p_restaurant_id     uuid,
  p_conversation_id   uuid,
  p_user_content      text,
  p_assistant_content text,
  p_context_meta      jsonb,
  p_input_tokens      integer,
  p_output_tokens     integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_asked_at   timestamptz;
  v_replied_at timestamptz;
  v_reply      jsonb;
  v_title      text := btrim(regexp_replace(p_user_content, '\s+', ' ', 'g'));
BEGIN
  IF length(v_title) > 80 THEN
    v_title := left(v_title, 79) || '…';
  END IF;

  PERFORM 1
     FROM public.chat_conversations c
    WHERE c.id = p_conversation_id
      AND c.restaurant_id = p_restaurant_id
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- now() is the same for every row in a transaction, and messages are read back
  -- in created_at order, so the two times are set here. They are taken after the
  -- lock so that concurrent exchanges do not interleave.
  v_asked_at := clock_timestamp();
  v_replied_at := v_asked_at + interval '1 microsecond';

  INSERT INTO public.chat_messages
    (conversation_id, restaurant_id, role, content, created_at)
  VALUES
    (p_conversation_id, p_restaurant_id, 'user', p_user_content, v_asked_at);

  WITH reply AS (
    INSERT INTO public.chat_messages
      (conversation_id, restaurant_id, role, content, context_meta,
       input_tokens, output_tokens, created_at)
    VALUES
      (p_conversation_id, p_restaurant_id, 'assistant', p_assistant_content, p_context_meta,
       p_input_tokens, p_output_tokens, v_replied_at)
    RETURNING id, role, content, context_meta, created_at
  )
  SELECT to_jsonb(reply) INTO v_reply FROM reply;

  UPDATE public.chat_conversations
     SET updated_at = v_replied_at,
         title = CASE WHEN title = 'New conversation' THEN v_title ELSE title END
   WHERE id = p_conversation_id;

  RETURN v_reply;
END;
$$;

-- CREATE OR REPLACE keeps the grants from 035. Repeated so that this file is
-- safe on its own.
REVOKE ALL ON FUNCTION public.save_chat_exchange(uuid, uuid, text, text, jsonb, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_chat_exchange(uuid, uuid, text, text, jsonb, integer, integer) TO service_role;

UPDATE public.chat_conversations c
   SET title = CASE WHEN length(q.question) > 80 THEN left(q.question, 79) || '…' ELSE q.question END
  FROM (
    SELECT DISTINCT ON (m.conversation_id)
           m.conversation_id, btrim(regexp_replace(m.content, '\s+', ' ', 'g')) AS question
      FROM public.chat_messages m
     WHERE m.role = 'user'
     ORDER BY m.conversation_id, m.created_at
  ) q
 WHERE q.conversation_id = c.id
   AND c.title = 'New conversation';

COMMIT;
