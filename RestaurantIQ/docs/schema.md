# Database Schema

RestaurantIQ uses PostgreSQL via Supabase. Forward-only SQL migrations in `restaurantiq-backend/migrations/` define the full schema, with no ORM and no auto-generated tables. Every index, constraint, and relationship is explicit and visible in `restaurantiq-backend/migrations/`.

All monetary values are stored as **integer cents** (e.g. `price_cents`, `total_cents`) to eliminate floating-point drift. Display formatting happens only in the frontend.

---

## Core business data

The five tables that represent real restaurant activity. Everything the analytics dashboard, margin analysis, and AI insights read comes from here.

```mermaid
erDiagram
    RESTAURANTS {
        uuid id PK
        uuid user_id FK "→ Supabase auth.users"
        text name
        text square_location_id
        text square_access_token "AES-256-GCM encrypted"
        text square_refresh_token "AES-256-GCM encrypted"
        timestamptz square_token_expires_at
        text doordash_store_id
        text doordash_access_token "AES-256-GCM encrypted"
        text doordash_refresh_token "AES-256-GCM encrypted"
        timestamptz doordash_token_expires_at
        bool delivery_connected
        timestamptz created_at
    }
    MENU_ITEMS {
        uuid id PK
        uuid restaurant_id FK
        text external_id "POS-side ID for idempotent upserts"
        text name
        text category
        text source "square | doordash | manual"
        int price_cents
        int cost_cents "nullable — unlocks margin analysis"
        timestamptz created_at
    }
    ORDERS {
        uuid id PK
        uuid restaurant_id FK
        text external_id "POS-side ID for deduplication"
        text source "square | doordash"
        int total_cents
        timestamptz ordered_at
        timestamptz created_at
    }
    ORDER_ITEMS {
        uuid id PK
        uuid order_id FK
        uuid menu_item_id "nullable FK"
        numeric quantity "fractional when sold by weight"
        int unit_price_cents
    }
    DAILY_SUMMARIES {
        uuid id PK
        uuid restaurant_id FK
        uuid menu_item_id "nullable FK — ON DELETE SET NULL"
        date date
        numeric total_quantity
        int total_revenue_cents
        int total_orders
    }

    RESTAURANTS ||--o{ MENU_ITEMS : "owns"
    RESTAURANTS ||--o{ ORDERS : "receives"
    ORDERS ||--o{ ORDER_ITEMS : "contains"
    MENU_ITEMS |o--o{ ORDER_ITEMS : "referenced by"
    RESTAURANTS ||--o{ DAILY_SUMMARIES : "aggregates"
    MENU_ITEMS |o--o{ DAILY_SUMMARIES : "summarized in"
```

---

## Operations & sync infrastructure

The tables that power the distributed sync scheduler, locking, and the alerts engine.

```mermaid
erDiagram
    RESTAURANTS {
        uuid id PK
    }
    ALERTS {
        uuid id PK
        uuid restaurant_id FK
        uuid menu_item_id "nullable FK"
        text type "no_sales | trending_down | new_top_performer | unusual_spike | traffic_drop | chat_flagged"
        text severity "info | warning | critical"
        text title
        text message
        jsonb metadata
        bool is_read
        timestamptz created_at
    }
    INTEGRATION_SYNC_STATUS {
        uuid id PK
        uuid restaurant_id FK
        text provider "square | doordash"
        text status "connected | syncing | success | failed | disconnected | token_expired"
        timestamptz last_success_at
        timestamptz last_attempted_at
        text last_error
        timestamptz locked_at "non-null while sync holds the lock"
        uuid locked_by "attempt that holds the lock"
        timestamptz created_at
        timestamptz updated_at
    }
    SYNC_JOBS {
        uuid id PK
        uuid restaurant_id FK
        text provider "square | doordash"
        text trigger "scheduled | manual | retry"
        text status "pending | running | success | failed | pending_retry | failed_permanently | skipped"
        timestamptz started_at
        timestamptz completed_at
        int duration_ms
        int retry_count
        text last_error
        timestamptz next_retry_at "null for terminal statuses"
        int catalog_count
        int order_count
        timestamptz created_at
    }
    SCHEDULER_STATE {
        int id PK "always 1 — enforced singleton"
        text leader_instance_id
        timestamptz leader_acquired_at
        timestamptz last_tick_at
        int last_tick_jobs_processed
        int last_tick_duration_ms
        timestamptz updated_at
    }

    RESTAURANTS ||--o{ ALERTS : "triggers"
    RESTAURANTS ||--o{ INTEGRATION_SYNC_STATUS : "tracked by"
    RESTAURANTS ||--o{ SYNC_JOBS : "logged in"
```

---

## AI features

Persistent AI chat and the purchasing forecast cache.

```mermaid
erDiagram
    RESTAURANTS {
        uuid id PK
    }
    CHAT_CONVERSATIONS {
        uuid id PK
        uuid restaurant_id FK
        text title
        timestamptz created_at
        timestamptz updated_at
    }
    CHAT_MESSAGES {
        uuid id PK
        uuid conversation_id FK
        uuid restaurant_id "denormalized FK — avoids join for daily cap check"
        text role "user | assistant"
        text content
        jsonb context_meta "data window attached to this reply"
        int input_tokens "null on user messages"
        int output_tokens "null on user messages"
        timestamptz created_at
    }
    FORECAST_CACHE {
        uuid id PK
        uuid restaurant_id FK,UK
        jsonb payload "full forecast result — GET reads this directly"
        int input_tokens
        int output_tokens
        int trailing_days
        int projection_days
        timestamptz generated_at
    }

    RESTAURANTS ||--o{ CHAT_CONVERSATIONS : "holds"
    CHAT_CONVERSATIONS ||--o{ CHAT_MESSAGES : "contains"
    RESTAURANTS ||--o| FORECAST_CACHE : "caches"
```

---

## Design thought process

### Multi-tenancy by column, not by schema

Every tenant table carries `restaurant_id`, except `order_items`, which belongs to a restaurant through its order. Every backend route resolves it from `req.user.sub` (the JWT `sub` claim issued by Supabase Auth) and appends `WHERE restaurant_id = $1` to every query. There are no shared rows, and no path for one restaurant to read another's data — the primary guard lives in code that runs on every request.

```
JWT sub → restaurants.user_id → restaurants.id → WHERE restaurant_id = $1
```

As a defense-in-depth backstop, migration `024_enable_rls_backstop.sql` enables Row-Level Security on every tenant table with **no** policies. The backend connects with the Supabase service-role key (which bypasses RLS), so this is purely additive — every query keeps working unchanged. Its purpose is to default-deny the `anon`/`authenticated` roles: if the public anon key the frontend ships ever reaches these tables via PostgREST directly, RLS returns zero rows instead of leaking data. It does not catch a missed `WHERE restaurant_id = $1` in the backend, because the service role bypasses it. Code-level scoping is what enforces that.

The database also checks links between rows (migration 038). In tables that store `restaurant_id`, a foreign key to a menu item, insight or conversation includes it, so a row cannot point at another restaurant's data. `order_items` has no `restaurant_id`, so a trigger compares the restaurant of the order with that of the menu item. This stops a wrong write. It does not filter reads, so every query still needs its own `restaurant_id` filter.

### All money as integer cents

`price_cents`, `total_cents`, `unit_price_cents`, `total_revenue_cents` — every monetary column is a plain integer. Floating-point arithmetic is never used for revenue, margin, or profit calculations. The only place `$` symbols and decimal points appear is in frontend formatting functions.

### Pre-computed aggregates alongside raw events

`orders` and `order_items` are kept verbatim from the POS, preserving the full audit trail. During ingestion, the persistence layer rebuilds `daily_summaries` for the trailing 30 days. Most analytics queries read `daily_summaries`. Three need detail it does not hold, so they group raw rows in Postgres: `hourly_sales` for the dashboard heatmap, `channel_sales` for channel margins (both migration 028), and `daily_order_counts` for the number of orders per day (migration 037). `total_orders` cannot give that last one, because it is counted per item and an order with three items is in it three times. All three take a `restaurant_id`, and only `service_role` can execute them.

This means:
- New analytics queries start from a small, indexed summary table rather than a potentially large orders table.
- The write path (ingestion) and the read path (analytics) never compete for the same rows.
- Revenue history is preserved even when a menu item is deleted. `daily_summaries.menu_item_id` is `ON DELETE SET NULL`, not `ON DELETE CASCADE` — historical totals survive. Production had `CASCADE` until migration 038.

### Denormalization for hot-path queries

Two tables break strict 3NF on purpose:

**`chat_messages.restaurant_id`** is redundant — you can reach it via `chat_conversations`. But the daily message cap check counts user messages per restaurant per day. Adding `restaurant_id` directly lets that query hit a single-table index (`restaurant_id, role, created_at DESC`) without a join on the hot chat write path.

**`alerts.restaurant_id`** is also redundant (reachable via `menu_item_id → menu_items → restaurant_id`). The unread count query runs on every page load. Making it a one-clause `WHERE restaurant_id = $1 AND is_read = false` avoids a two-table join at the most frequently executed query site in the app.

Storage is cheap. Joins on hot paths compound at scale.

### Two-table sync architecture

`integration_sync_status` and `sync_jobs` look related but serve fundamentally different purposes:

| Table | Row count | Write pattern | Purpose |
|---|---|---|---|
| `integration_sync_status` | One per (restaurant, provider) | `UPDATE` in-place | Current health snapshot + per-restaurant mutex |
| `sync_jobs` | One per sync attempt, growing | `INSERT` only | Durable audit log + retry queue |

The `locked_at` column on `integration_sync_status` is the per-restaurant mutex. Lock acquisition is a single conditional `UPDATE … WHERE locked_at IS NULL OR locked_at < NOW() - interval '10 minutes'`. Postgres row-level locking serializes concurrent writers, so exactly one instance acquires the lock. The stale-window condition lets a crashed process's lock be reclaimed rather than wedging forever. Each acquisition writes a new `locked_by` token, and release only matches that token, so an attempt that lost a stale lock cannot free the new holder's.

Retries live entirely in `sync_jobs` as rows with `status = 'pending_retry'` and a non-null `next_retry_at`. The scheduler picks them up on the next tick. There are no `setTimeout`s and no in-memory queues — retries survive crashes and rolling deploys. Backoff schedule: 0 s → 1 m → 5 m → 15 m → 60 m → `failed_permanently`. Auth failures go straight to `failed_permanently`; there is no point retrying a dead credential.

### Enforced singleton: scheduler_state

`scheduler_state` enforces `id = 1` via both a column `CHECK` constraint and a primary key. Only one row can ever exist. The migration inserts it with `ON CONFLICT (id) DO NOTHING`, so the "row not found" case never occurs in application code. The elected leader instance writes its ID and heartbeat timestamp; monitoring and the sync-metrics endpoint read it.

### Forward-only migrations, no ORM

Every migration is a plain SQL file applied in order by a custom runner (`src/scripts/migrate.ts`) that records each name in a `schema_migrations` table. No ORM is used anywhere in the backend. Every index, constraint, and query plan is written explicitly and visible in the source. Reading the migrations in order is reading the full history of every schema decision.

### OAuth tokens encrypted at rest

`square_access_token`, `square_refresh_token`, `doordash_access_token`, and `doordash_refresh_token` on the `restaurants` table are AES-256-GCM encrypted before being written and decrypted after being read. The `TOKEN_ENCRYPTION_KEY` environment variable (32-byte hex) is the only secret. The encryption layer (`src/lib/tokenCrypto.ts`) supports key rotation — old ciphertexts can be re-encrypted without revoking live tokens.

---

## Migration history

| # | Migration | What changed |
|---|---|---|
| 001 | `base_schema` | `restaurants`, `menu_items`, `orders`, `order_items`, `daily_summaries`, `alerts`. These were created by hand in Supabase, so this file was written later from production's structure. It does nothing where they exist |
| 002 | `square_integration` | Rename `toast_guid` → `square_location_id`; add `square_access_token`; extend `source` CHECK |
| 003a | `restaurants_user_id` | Add `restaurants.user_id` (FK to auth.users) |
| 003b | `daily_summaries_menu_item_fk` | Formalize the `daily_summaries → menu_items` FK required for Supabase embed joins |
| 004 | `restaurants_user_id_not_null` | Make `user_id` NOT NULL after backfill |
| 005 | `menu_items_external_id` | Add `menu_items.external_id` for idempotent POS upserts |
| 006 | `orders_source_square` | Extend `orders.source` CHECK to include `square` |
| 007 | `order_items_fks` | Add FKs from `order_items` to `orders` and `menu_items` |
| 008 | `menu_items_unique_constraint` | Add `UNIQUE (restaurant_id, source, external_id)` to enable upsert-on-conflict |
| 009 | `alerts_engine` | Add `severity`, `title`, `message`, `metadata` to `alerts`; add dedup index |
| 010 | `alerts_dedup_key` | Covering index for alert deduplication window queries |
| 011 | `alerts_type_check` | Extend `alerts.type` CHECK: `unusual_spike`, `traffic_drop` |
| 012 | `alerts_list_index` | Index on `(restaurant_id, is_read, created_at DESC)` for list queries |
| 013 | `restaurants_user_id_unique` | `UNIQUE` constraint on `restaurants.user_id` (one restaurant per user) |
| 014 | `daily_summaries_unique` | `UNIQUE (restaurant_id, menu_item_id, date)` for upsert-on-conflict |
| 015 | `orders_external_id` | Add `orders.external_id` for order-level deduplication |
| 016 | `doordash_integration` | Add `doordash_access_token`, `doordash_refresh_token`, `doordash_token_expires_at` |
| 017 | `square_token_refresh` | Add `square_refresh_token`, `square_token_expires_at` (mirrors DoorDash pattern) |
| 018 | `integration_sync_status` | New table: per-restaurant per-provider health snapshot + mutex |
| 019 | `sync_jobs` | New table: append-only audit log and retry queue for the distributed scheduler |
| 020 | `scheduler_state` | New singleton table: leader election observability |
| 021 | `chat_conversations` | New tables: `chat_conversations` + `chat_messages` for persistent AI chat |
| 022 | `forecast_cache` | New table: cached purchasing forecast payloads |
| 023 | `alerts_type_check_chat` | Extend `alerts.type` CHECK to include `chat_flagged` |
| 028 | `analytics_functions` | New functions: `channel_sales` and `hourly_sales`, executable by `service_role` only |
| 029 | `revoke_public_api_access` | Row-level security on `schema_migrations`; revoke `anon` and `authenticated` on all public tables |
| 030 | `sync_lock_owner` | Add `integration_sync_status.locked_by` |
| 031 | `orders_unique_external_id` | `UNIQUE (restaurant_id, source, external_id)` on `orders`, replacing the index from 015 |
| 032 | `ingest_orders_function` | `ingest_orders` SQL function; quantities become `NUMERIC` |
| 033 | `rebuild_daily_summaries` | Data repair, no schema change: recalculates `daily_summaries` from stored orders |
| 034 | `sync_metrics_function` | `sync_metrics` SQL function for the sync metrics totals; index on `sync_jobs (restaurant_id, created_at DESC)` |
| 035 | `chat_and_insight_functions` | `list_chat_conversations` counts messages in SQL; `save_chat_exchange` and `set_insight_status` write related rows in one transaction |
| 036 | `order_item_checks_and_forecast_cache` | `CHECK`s (`NOT VALID`) that `order_items.quantity` and `unit_price_cents` are not negative; one `forecast_cache` row per restaurant (deletes older rows, adds `UNIQUE (restaurant_id)` and a replace-on-insert trigger); drops the duplicate index `restaurants_user_id_idx` |
| 037 | `daily_order_counts` | `daily_order_counts` SQL function: orders per UTC day, for insights and advisor chat |
| 038 | `same_restaurant_links` | Foreign keys to `menu_items`, `insights` and `chat_conversations` now include `restaurant_id`; triggers stop an order line from using another restaurant's menu item and stop `orders` and `menu_items` from changing restaurant; deleting a menu item now keeps its `daily_summaries` rows and deletes its alerts |
| 039 | `base_table_cleanup` | Drops a duplicate unique constraint on `daily_summaries`; `order_items.order_id` is `NOT NULL` |
| 040 | `chat_titles` | `save_chat_exchange` names a conversation after its first question; conversations with the default title are renamed the same way |
