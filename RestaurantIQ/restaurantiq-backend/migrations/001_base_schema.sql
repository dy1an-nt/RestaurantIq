-- 001_base_schema.sql
-- The six tables that were created by hand in Supabase before the numbered
-- migrations began. Without this file a new database cannot be built from the
-- repo, because every later migration assumes these tables exist.
--
-- It was written from a structure dump of production (Postgres 17.6, with
-- migrations 002 to 033 applied), minus everything those migrations add. It
-- keeps production's quirks on purpose, so that a new database and production
-- have the same structure after every migration. Later migrations correct them:
--   - restaurant_id allows null on four tables, and two delete rules differ from
--     what 003 and the docs describe (038)
--   - daily_summaries has the same unique constraint as 014 under another name,
--     and order_items.order_id allows null (039)
--
-- On a database that already has these tables this does nothing.
--
-- Needs a Supabase project: 003 refers to auth.users, and the backend connects
-- as service_role.
--
-- Rollback: none. Dropping these tables deletes all of the app's data.
--
-- Idempotent.

BEGIN;

CREATE TABLE IF NOT EXISTS public.restaurants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  location           text,
  pos_connected      boolean DEFAULT false,
  delivery_connected boolean DEFAULT false,
  toast_guid         text,
  doordash_store_id  text,
  created_at         timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.menu_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid REFERENCES public.restaurants (id) ON DELETE CASCADE,
  name          text NOT NULL,
  category      text,
  price_cents   integer NOT NULL,
  cost_cents    integer,
  source        text DEFAULT 'manual',
  created_at    timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid REFERENCES public.restaurants (id) ON DELETE CASCADE,
  source        text,
  total_cents   integer NOT NULL,
  ordered_at    timestamptz NOT NULL,
  created_at    timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.order_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid,
  menu_item_id     uuid,
  quantity         integer NOT NULL,
  unit_price_cents integer NOT NULL
);

CREATE TABLE IF NOT EXISTS public.daily_summaries (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id       uuid REFERENCES public.restaurants (id) ON DELETE CASCADE,
  menu_item_id        uuid REFERENCES public.menu_items (id) ON DELETE CASCADE,
  date                date NOT NULL,
  total_quantity      integer DEFAULT 0,
  total_revenue_cents integer DEFAULT 0,
  total_orders        integer DEFAULT 0,
  UNIQUE (restaurant_id, menu_item_id, date)
);

CREATE TABLE IF NOT EXISTS public.alerts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid REFERENCES public.restaurants (id) ON DELETE CASCADE,
  menu_item_id  uuid REFERENCES public.menu_items (id),
  type          text NOT NULL,
  is_read       boolean DEFAULT false,
  created_at    timestamptz DEFAULT now()
);

GRANT ALL ON public.restaurants, public.menu_items, public.orders,
             public.order_items, public.daily_summaries, public.alerts
  TO service_role;

COMMIT;
