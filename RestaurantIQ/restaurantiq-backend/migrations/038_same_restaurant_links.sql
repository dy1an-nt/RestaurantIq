-- 038_same_restaurant_links.sql
-- Refuse a row that links to another restaurant's menu item, insight,
-- conversation or order.
--
-- The backend connects as service_role, which bypasses row-level security, so
-- its own queries were the only thing keeping restaurants apart. The foreign
-- keys checked that the linked row exists, not whose it is.
--
-- Tables that store restaurant_id
-- -------------------------------
-- These foreign keys now include restaurant_id:
--   daily_summaries, alerts, insights  -> menu_items
--   insight_events                     -> insights
--   chat_messages                      -> chat_conversations
-- Each replaces the old key instead of joining it, because two keys between the
-- same tables make a PostgREST embed such as menu_items(name) ambiguous. The old
-- keys are found by their columns, not by name, because the first tables were
-- created by hand. The parents get a unique (restaurant_id, id) for the keys to
-- point at.
--
-- Two delete rules change, because the keys made by hand did not do what 003 and
-- the docs describe:
--   daily_summaries  was CASCADE, so deleting a menu item deleted its sales
--                    history. Now the history stays, without the item.
--   alerts           had no rule, so an item with an alert could not be deleted.
--                    Now its alerts are deleted with it.
-- The other three keep the rule they had.
--
-- A null restaurant_id would skip the check. Four of the tables made by hand
-- allow null, so they are set to NOT NULL.
--
-- order_items
-- -----------
-- It has no restaurant_id, and adding one means rewriting the largest table and
-- indexing orders again. A trigger compares the order's restaurant with the
-- menu item's instead, once per statement. restaurant_id on orders and
-- menu_items can no longer change, because that would get around the check.
--
-- The check runs as its owner (SECURITY DEFINER). Deleting an account makes
-- Supabase Auth's own role set off the cascade, and a statement trigger runs as
-- that role, which cannot read these tables. The function takes no input and
-- returns nothing, and a trigger function cannot be called directly.
--
-- Every refusal has SQLSTATE 23503, the same as a foreign key violation.
--
-- Existing data
-- -------------
-- All of it is checked. If any link crosses restaurants, or a restaurant_id is
-- missing, the migration fails, names the table and changes nothing. A crossed
-- link would mean one restaurant's data reached another, so find out how before
-- correcting it.
--
-- Locking
-- -------
-- Reads and writes on these tables wait while it runs, so run it when syncs are
-- quiet. If a lock is not granted within 5 seconds the migration stops, changing
-- nothing, and can be run again. A sync that is already running can deadlock with
-- it, and Postgres may cancel either one. Both are safe to retry.
--
-- Requires Postgres 15 or later, for ON DELETE SET NULL (column).
--
-- Deploy order
-- ------------
-- Independent of the backend. No code change needs it, and the backend from
-- before it keeps working.
--
-- Rollback
-- --------
-- In a new numbered migration, drop the four triggers and their two functions,
-- replace each foreign key below with one on the single column, then drop the
-- three unique (restaurant_id, id) constraints.
--
-- Idempotent.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  child   text;
  parent  text;
  link    record;
  old_key text;
BEGIN
  FOREACH child IN ARRAY ARRAY['menu_items', 'orders', 'daily_summaries', 'alerts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN restaurant_id SET NOT NULL', child);
  END LOOP;

  FOREACH parent IN ARRAY ARRAY['menu_items', 'insights', 'chat_conversations'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = ('public.' || parent)::regclass
         AND conname = parent || '_restaurant_id_id_key'
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (restaurant_id, id)',
                     parent, parent || '_restaurant_id_id_key');
    END IF;
  END LOOP;

  FOR link IN
    SELECT * FROM (VALUES
      ('daily_summaries', 'menu_item_id',    'menu_items',         'SET NULL (menu_item_id)'),
      ('alerts',          'menu_item_id',    'menu_items',         'CASCADE'),
      ('insights',        'menu_item_id',    'menu_items',         'SET NULL (menu_item_id)'),
      ('insight_events',  'insight_id',      'insights',           'CASCADE'),
      ('chat_messages',   'conversation_id', 'chat_conversations', 'CASCADE')
    ) AS v(child, col, parent, on_delete)
  LOOP
    FOR old_key IN
      SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attname = link.col
       WHERE c.contype = 'f'
         AND c.conrelid = ('public.' || link.child)::regclass
         AND c.confrelid = ('public.' || link.parent)::regclass
         AND c.conkey = ARRAY[a.attnum]
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', link.child, old_key);
    END LOOP;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = ('public.' || link.child)::regclass
         AND conname = link.child || '_same_restaurant_fkey'
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (restaurant_id, %I)
           REFERENCES public.%I (restaurant_id, id) ON DELETE %s',
        link.child, link.child || '_same_restaurant_fkey', link.col, link.parent, link.on_delete);
    END IF;
  END LOOP;
END $$;

-- The two subqueries keep this to one primary key lookup each per line. As a
-- join, a cached plan could read all of orders.
CREATE OR REPLACE FUNCTION public.order_items_check_restaurant()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM new_lines n
     WHERE n.menu_item_id IS NOT NULL
       AND (SELECT o.restaurant_id FROM public.orders o WHERE o.id = n.order_id)
        <> (SELECT m.restaurant_id FROM public.menu_items m WHERE m.id = n.menu_item_id)
  ) THEN
    RAISE EXCEPTION 'order_items: a line links an order to another restaurant''s menu item'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.refuse_restaurant_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '%: a row cannot move to another restaurant', TG_TABLE_NAME
    USING ERRCODE = 'foreign_key_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.order_items_check_restaurant() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refuse_restaurant_change() FROM PUBLIC, anon, authenticated;

-- One trigger per event, because Postgres allows only one event for a trigger
-- that reads the changed rows as a table.
DROP TRIGGER IF EXISTS order_items_check_restaurant_insert ON public.order_items;
CREATE TRIGGER order_items_check_restaurant_insert
  AFTER INSERT ON public.order_items
  REFERENCING NEW TABLE AS new_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.order_items_check_restaurant();

DROP TRIGGER IF EXISTS order_items_check_restaurant_update ON public.order_items;
CREATE TRIGGER order_items_check_restaurant_update
  AFTER UPDATE ON public.order_items
  REFERENCING NEW TABLE AS new_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.order_items_check_restaurant();

DROP TRIGGER IF EXISTS orders_refuse_restaurant_change ON public.orders;
CREATE TRIGGER orders_refuse_restaurant_change
  BEFORE UPDATE OF restaurant_id ON public.orders
  FOR EACH ROW WHEN (OLD.restaurant_id IS DISTINCT FROM NEW.restaurant_id)
  EXECUTE FUNCTION public.refuse_restaurant_change();

DROP TRIGGER IF EXISTS menu_items_refuse_restaurant_change ON public.menu_items;
CREATE TRIGGER menu_items_refuse_restaurant_change
  BEFORE UPDATE OF restaurant_id ON public.menu_items
  FOR EACH ROW WHEN (OLD.restaurant_id IS DISTINCT FROM NEW.restaurant_id)
  EXECUTE FUNCTION public.refuse_restaurant_change();

-- After the triggers exist, so no line can arrive between this and the check.
DO $$
DECLARE
  bad bigint;
BEGIN
  SELECT count(*) INTO bad
    FROM public.order_items i
    JOIN public.orders o ON o.id = i.order_id
    JOIN public.menu_items m ON m.id = i.menu_item_id
   WHERE o.restaurant_id <> m.restaurant_id;
  IF bad > 0 THEN
    RAISE EXCEPTION 'order_items: % stored lines link an order to another restaurant''s menu item', bad
      USING ERRCODE = 'foreign_key_violation';
  END IF;
END $$;

COMMIT;
