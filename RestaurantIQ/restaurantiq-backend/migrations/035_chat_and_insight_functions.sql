-- 035_chat_and_insight_functions.sql
-- Count chat messages in Postgres, and write related rows in one transaction.
--
--   list_chat_conversations  used by GET /api/chat/conversations
--   save_chat_exchange       used by POST /api/chat/conversations/:id/messages
--   set_insight_status       used by PATCH /api/insights/:id
--
-- The list used to read every message row to count them. PostgREST stops at
-- 1,000 rows with no error, so later conversations showed 0 messages. A chat
-- exchange and an insight change were each two or three API requests, so a
-- failure between them left half the data.
--
-- Every function takes the restaurant id and filters on it. The two that write
-- return NULL, and change nothing, when the row is missing or belongs to another
-- restaurant.
--
-- Locking
-- -------
-- Creating the functions locks no table. When it runs, save_chat_exchange locks
-- its conversation row, so two replies to one conversation are saved one after
-- the other and a delete waits for the save. set_insight_status locks the one
-- insight it updates.
--
-- Access
-- ------
-- As in 028, EXECUTE is revoked from each role by name and the functions run as
-- the caller (SECURITY INVOKER).
--
-- Deploy order
-- ------------
-- Apply this before deploying the backend that calls it. Nothing changes for
-- the old backend. Without it the new backend cannot list conversations or
-- change an insight, and a chat message calls Claude and then fails to save.
--
-- Rollback
-- --------
-- Deploy the previous backend first, then:
--   DROP FUNCTION IF EXISTS public.list_chat_conversations(uuid);
--   DROP FUNCTION IF EXISTS public.save_chat_exchange(uuid, uuid, text, text, jsonb, integer, integer);
--   DROP FUNCTION IF EXISTS public.set_insight_status(uuid, uuid, text);
-- Put the drops in a new numbered migration. If they are run by hand, the
-- runner still lists 035 as applied and will not create the functions again.
--
-- Idempotent.

BEGIN;

-- One JSON value rather than rows, so PostgREST's row cap cannot cut off the
-- list. No limit: the sidebar has no way to ask for older conversations, so a
-- limit would hide them.
CREATE OR REPLACE FUNCTION public.list_chat_conversations(
  p_restaurant_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.updated_at DESC, r.id), '[]'::jsonb)
    FROM (
      SELECT c.id, c.title, c.created_at, c.updated_at,
             (SELECT count(*)
                FROM public.chat_messages m
               WHERE m.conversation_id = c.id
                 AND m.restaurant_id = p_restaurant_id) AS message_count
        FROM public.chat_conversations c
       WHERE c.restaurant_id = p_restaurant_id
    ) r;
$$;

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
BEGIN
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
     SET updated_at = v_replied_at
   WHERE id = p_conversation_id;

  RETURN v_reply;
END;
$$;

-- Returns the updated insight. The event records the owner's action.
CREATE OR REPLACE FUNCTION public.set_insight_status(
  p_restaurant_id uuid,
  p_insight_id    uuid,
  p_status        text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_updated jsonb;
BEGIN
  WITH updated AS (
    UPDATE public.insights i
       SET status = p_status,
           resolved_at = CASE WHEN p_status = 'active' THEN NULL ELSE now() END
     WHERE i.id = p_insight_id
       AND i.restaurant_id = p_restaurant_id
    RETURNING i.id, i.status, i.priority, i.title, i.resolved_at
  )
  SELECT to_jsonb(updated) INTO v_updated FROM updated;

  IF v_updated IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.insight_events (restaurant_id, insight_id, event)
  VALUES (p_restaurant_id, p_insight_id,
          CASE WHEN p_status = 'active' THEN 'reactivated' ELSE p_status END);

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.list_chat_conversations(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_chat_exchange(uuid, uuid, text, text, jsonb, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_insight_status(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_chat_conversations(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_chat_exchange(uuid, uuid, text, text, jsonb, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_insight_status(uuid, uuid, text) TO service_role;

COMMIT;
