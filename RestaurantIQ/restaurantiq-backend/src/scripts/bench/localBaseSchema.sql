-- Base tables for a throwaway local database. NOT a migration.
--
-- The hosted database had these six tables before migration 002, and no file in
-- this repo creates them. This is a reconstruction from docs/schema.md, the
-- columns the code reads and writes, and what migrations 002 to 027 assume. The
-- hosted schema may have extra indexes, defaults or constraints that are not
-- recorded anywhere here, so never run this against a hosted project.

BEGIN;

CREATE TABLE restaurants (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  location           text,
  toast_guid         text,
  doordash_store_id  text,
  pos_connected      boolean NOT NULL DEFAULT false,
  delivery_connected boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE menu_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  name          text NOT NULL,
  category      text,
  source        text NOT NULL DEFAULT 'manual',
  price_cents   integer NOT NULL,
  cost_cents    integer,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  source        text NOT NULL,
  total_cents   integer NOT NULL,
  ordered_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL,
  menu_item_id     uuid,
  quantity         integer NOT NULL,
  unit_price_cents integer NOT NULL
);

CREATE TABLE daily_summaries (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id       uuid NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  menu_item_id        uuid,
  date                date NOT NULL,
  total_quantity      integer NOT NULL,
  total_revenue_cents integer NOT NULL,
  total_orders        integer NOT NULL
);

CREATE TABLE alerts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants (id) ON DELETE CASCADE,
  menu_item_id  uuid REFERENCES menu_items (id) ON DELETE CASCADE,
  type          text NOT NULL,
  is_read       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

GRANT ALL ON restaurants, menu_items, orders, order_items, daily_summaries, alerts TO service_role;

COMMIT;
