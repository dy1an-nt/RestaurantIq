# Sharp Edges — canonical catalog

The single source of truth for pitfalls this codebase has already hit. Every agent
(architect, backend, frontend, QA, teaching) reads this before working; when a new
pattern-level bug is found, add it **here** (and the full war story to [`bugs.md`](bugs.md))
rather than to an agent definition. Agent files must point here, not copy from here.

## Shared helpers

Each job below has one implementation. Call it, even when an older file nearby
carries its own copy. When you add a helper that replaces a repeated
block, add it to this list in the same PR. Paths are under
`restaurantiq-backend/src/` or `restaurantiq-frontend/src/`.

| Job | Helper | Where |
| --- | --- | --- |
| Resolve the caller's restaurant (the tenant boundary) | `requireRestaurant(columns?)`, sets `req.restaurantId` and `req.restaurant` | backend `middleware/requireRestaurant.ts` |
| Scope a request to the caller's restaurant | Use `req.restaurantId` from `requireRestaurant()`. Routes take no restaurant id from the client | backend `middleware/requireRestaurant.ts` |
| Add a provider integration's routes | `makeIntegrationRouter(config)` with the provider's `TokenProvider`; `supportsDisconnect` mounts `/disconnect`, and a `revoke` on the `TokenProvider` makes it also revoke the token at the provider | backend `routes/integrations/makeIntegrationRouter.ts` |
| Return an error from a route | `throw new ApiError(status, message, { cause })`. The message is sent to the client; the Supabase error goes in `cause` and is only logged. `express-async-errors` forwards any throw to `errorHandler`, which writes the `{ data: null, error }` envelope | backend `middleware/errorHandler.ts` |
| Validate a request body or query | `validateBody(schema)`, `validateQuery(schema)` | backend `middleware/validate.ts` |
| Encrypt or decrypt a provider token | `encryptToken`, `decryptTokenSafe`, `decryptTokenWithMeta` | backend `lib/tokenCrypto.ts` |
| Get a usable provider access token before a sync | `ensureFreshToken(restaurant, provider)` with the provider's `TokenProvider` (`SQUARE_TOKENS`, `DOORDASH_TOKENS`). A new integration adds its own `TokenProvider` rather than its own refresh function | backend `services/ingestion/ensureFreshToken.ts` |
| Turn `?days=` into a date window | `windowQuerySchema`, `resolveWindow` | backend `lib/analyticsWindow.ts` |
| Query the database | the `supabase` client | backend `db.ts` |
| Multiply a quantity by a price in cents | `lineCents(quantity, unitCents)`, which matches Postgres `round(quantity * cents)` | backend `lib/lineCents.ts` |
| Write an amount of money in text | `formatCents(cents)`, e.g. `$1,234.50` | backend `lib/formatCents.ts` |
| Give Claude sales totals or comparisons | `buildSalesFigures` for the fixed periods, `totalRanges` for any dates | backend `services/salesFigures.ts` |
| Check the dollar amounts and percentages in an AI answer | `figuresNotIn(text, given)` lists the ones that are not in the data | backend `services/figuresNotIn.ts` |
| Read every row of a query that can pass 1,000 rows | `selectAllPaged(build)`, with an `.order()` that ends in a unique column | backend `lib/selectAllPaged.ts` |
| Count orders per day | `fetchDailyOrderCounts(restaurantId, fromDate)`. Never add up `daily_summaries.total_orders` across items | backend `services/dailyOrderCounts.ts` |
| Call the backend from the UI | `apiJson<T>(path, init)` returns `data` or throws the server's `error`. A view that must fail quietly catches the throw. Use bare `apiFetch` only when the raw `Response` matters | frontend `lib/api.ts` |
| Show money | `formatCents` (exact), `formatDollars` (headline), `formatCompactDollars` (chart axes, "$1.2k"). Never divide cents by 100 in a component, except to fill an input box | frontend `lib/format.ts` |
| Show money or a relative time | `formatCents`, `formatDollars`, `relativeTime` | frontend `lib/format.ts` |

## Environment & config

- **Env vars are read lazily.** `dotenv.config()` runs in `server.ts` *after* imports, so
  `process.env.X` at module load time is `undefined`. Read env vars inside functions.
  (Hit with the JWKS URL — see `restaurantiq-backend/src/middleware/auth.ts`.)
- **Frontend env vars** must be prefixed `VITE_` and declared in `src/vite-env.d.ts`,
  or Vite won't expose them / TypeScript won't compile.
- **Vite proxy**: dev-server `/api/*` calls fail unless `vite.config.ts` proxies to `:3001`.
- **Observability SDKs capture credentials by default.** Anything that auto-attaches
  request context (Sentry and friends) will ship the onboarding request body —
  which carries a Square access token — plus the `Authorization` header, to a
  third party. Strip structurally (drop the body, allowlist headers) *and*
  pattern-scrub the event; predicting every field that could hold a secret does
  not work. See `src/config/sentryScrub.ts`.

## Environment & config (continued)

- **`npm run dev` talks to production unless you stop it.** The backend `.env`
  points at a real Supabase project, so starting the dev server acquires
  scheduler leadership and begins executing queued retry jobs against live
  restaurant data. Set `SYNC_SCHEDULER_ENABLED=false` in your local `.env`
  before running it. The guard exists in `startScheduler()`, it is just not on
  by default. A job interrupted this way stays `running` forever, because
  nothing reaps that state: `findDueRetryJobs` only returns `pending_retry`,
  so every other failure path self-heals on a timer and this one does not.

- **Raw errors reach the client outside production.** `errorHandler` sends the
  real message of any thrown error that is not an `ApiError` unless
  `NODE_ENV=production`. A deploy with `NODE_ENV` unset sends Supabase and Node
  internals to clients. Throw `ApiError` with the details in `cause`, and set
  `NODE_ENV=production` on every deployed environment.

## Supabase / PostgREST

- **Embed shape depends on cardinality.** A to-one (many-to-one) embed returns an **object**;
  a to-many embed returns an **array**. Don't unwrap to-one embeds with `[0]` — the access
  silently yields `undefined` and `??` fallbacks mask it (bug #17; supersedes bug #4's
  "always arrays" lesson). Never hand-write the TypeScript type for an embed — derive it
  from a real fixture response.
- **Embeds require real FK constraints**, not just matching column names. Missing FK →
  embed silently returns empty. Verify the FK exists or use a two-step fetch
  (parent rows → children via `.in('parent_id', ids)`). (Migration 007 + the
  `ingestSquare.ts` rewrite.)
- **`upsert` + partial unique indexes don't mix.** `onConflict: 'a,b,c'` translates to
  `ON CONFLICT (a,b,c)` without the `WHERE` predicate. Use a regular `UNIQUE` constraint.
  (Migration 008.)
- **An unranged `select()` is silently truncated.** PostgREST applies a max-rows cap
  (commonly 1000) and returns a short result with no error, so a full-table read looks
  complete right up until the table outgrows the cap. Any read whose correctness depends
  on seeing every row must page with `.range()` and carry an explicit `.order()`, because
  range paging over an unordered query can repeat or skip rows. (`readLastAttempts` in
  `services/scheduler/index.ts`.) The order must end in a unique column such as `id`.
  Rows that tie on `ordered_at` or `date` can come back in a different order for each
  page, so one is counted twice and another is missed while the row count still looks right.
- **A long `.in()` list fails on URL length before it reaches the database.** Each UUID
  adds 39 characters to the query string. A local Supabase gateway answers 414 above
  8,192 characters, which is 208 ids, and Node's `fetch` rejected direct PostgREST
  responses somewhere between 400 and 440. Keep batches to 200 ids or fewer, and
  page each batch as well, because the row cap applies to every response. If the
  rows are only going to be summed, group them in a SQL function instead.
  (`channel_sales` in migration 028.)
- **Revoking a function from `PUBLIC` does not lock it down on Supabase.** Default
  privileges grant EXECUTE on every new `public` function to `anon` and
  `authenticated` by name, so anyone with the public key can call it. Revoke all
  three, then grant `service_role`. (Migration 028, checked by
  `analyticsFunctions.dbtest.ts`.)
- **Rebuild a daily total from whole days only.** A window that starts at "now minus
  30 days" starts partway through a day. Reading orders from that instant and then
  replacing the row for that date overwrites a full day with part of one, on every
  run. Pass dates (`YYYY-MM-DD`) and read from midnight to the next midnight. Test
  with a clock that is not midnight, because midnight hides this. (`recomputeRange`
  in `services/ingestion/persistence.ts`, bug #21 in `bugs.md`.)
- **Compare full days, and the same number of them.** Today has just started for
  part of every day, and the UTC day can change in the middle of dinner service.
  Counting it as a full day makes steady sales look like a drop. End both periods
  before today, give them the same length, and test with no sales today.
  (`fetchItemStats` in `services/alertsService.ts`, `buildForecast` in
  `services/forecastService.ts` and the trend in `routes/menuItems.ts`, bug #24
  in `bugs.md`.) The same goes for data sent to Claude. Leave today out, or mark
  it unfinished and say so in the prompt. (`fetchInsightInputs` in
  `services/insightsService.ts`, `buildChatContext` in
  `services/chatDataContextBuilder.ts`.)
- **Never let Claude do arithmetic.** It adds up long lists wrongly, turns cents into
  the wrong dollars, and makes up a figure it was not given. Work out every total
  and change in code and send it in dollars, written the way it should be quoted.
  If a question can need any figure, as in chat, give the model a tool that asks
  our code for it, and check its arguments: dates outside the loaded data must not
  come back as $0. Then check the figures in the answer. Example values in prompts
  and tool descriptions matter too, because the model copies how they were made.
  (`services/salesFigures.ts`, `services/figuresNotIn.ts`, bug #25 in `bugs.md`.)
- **Tell Claude what it may name, and it will guess the rest.** Asked for bundles
  without the menu, it offered sandwiches the restaurant does not sell. Given the
  menu's names, it guessed their prices. Say in the prompt what it has not been
  told, and check in code what can be checked. (`services/marketingService.ts`,
  bug #26 in `bugs.md`.)
- **Two Supabase clients exist**: `db.ts` (canonical) and a legacy one in `server.ts`
  (used only by `restaurantController.ts`). New code uses `db.ts`. Never add a third.
- **Check the row again when you write after a network call.** The owner can
  disconnect or reconnect while a token refresh waits on the provider, and an
  update filtered by `id` alone overwrites that choice. Filter on the state you
  read, and treat zero updated rows as "it changed". Never put a token in the
  filter, because PostgREST filters are part of the URL. The IV at the start of an
  encrypted token is safe to send, and it changes on every write.
  (`updateIfUnchanged` in `services/ingestion/ensureFreshToken.ts`, bug #22 in
  `bugs.md`.)
- **An upsert overwrites every column it is sent.** A sync that includes a
  placeholder for something the provider doesn't know (`cost_cents: 0`) erases
  what the owner entered on every run. Leave owner-entered columns out of the
  sync row so the conflict update never touches them (bug #19 in `bugs.md`).
  (`MenuItemRow` in `services/ingestion/types.ts`.)

## Schema & migrations

- **CHECK constraint gaps.** Adding a new value to an enum-style column (`source`, `type`)
  requires migrating the CHECK, named explicitly. Hit twice (`menu_items.source`,
  `orders.source`).
- **Migrations go through the tracked runner and must be idempotent where practical**
  (`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS … ADD`). Number each file and apply it
  with `npm run migrate`; never hand-paste production changes into the SQL editor.
- **Two API requests are two transactions.** Saving a parent and then its children
  in separate `supabase` calls leaves the parent alone if the second call fails,
  and a retry that skips existing parents never adds the children. Write both in
  one SQL function and call it with `supabase.rpc()`. (`ingest_orders`, migration
  032, bug #20.)
- **`now()` does not move inside a transaction.** Rows saved together get the same
  `created_at`, so rows that are read back in that order need their times set
  explicitly. (`save_chat_exchange`, migration 035.)
- **A `CHECK` on `order_items` can block a whole sync.** `ingest_orders` saves up
  to 1,000 orders in one transaction, so one line that breaks a constraint fails
  the batch and every retry. When you add a check, filter the line in
  `upsertOrders` first. (Migration 036.)
- **`IF NOT EXISTS` checks the name, not the definition.** Migration 003 meant to
  add `ON DELETE SET NULL`, found a hand-made key with the same name, and did
  nothing. Production deleted sales history with the menu item until migration
  038. To change a constraint that may exist, drop it and add it again.
- **A foreign key between two tenant tables includes `restaurant_id`.** A key on the
  `id` alone accepts another restaurant's row. Reference the parent's
  `(restaurant_id, id)`, and keep only one key between the two tables, or a
  PostgREST embed such as `menu_items(name)` becomes ambiguous and fails. With
  `ON DELETE SET NULL`, name the column to clear, or `restaurant_id` is cleared
  too. (Migration 038.)
- **A statement trigger set off by a cascade runs as whoever started the delete.**
  Deleting an account in Supabase runs as `supabase_auth_admin`, which cannot read
  the app's tables, so a `SECURITY INVOKER` trigger that reads one makes the
  delete fail. This applies to `AFTER ... FOR EACH STATEMENT` on any table the
  cascade updates or deletes from, even when no row matches. Make the function
  `SECURITY DEFINER` with `search_path = ''`. (`order_items_check_restaurant`,
  migration 038.)
- **Quantities can be fractional, money cannot.** Square sells by weight, so
  `order_items.quantity` and `daily_summaries.total_quantity` are `NUMERIC`. Round
  each line to a whole cent before summing: `lineCents` in TypeScript,
  `round(quantity::numeric * cents)` in SQL. A bare `Math.round(quantity * cents)`
  is a cent short on some lines, because 1.005 * 100 is 100.49999999999999. Never
  cast a quantity to an integer type.

## Async & scheduling

- **`Promise.race` does not cancel the loser.** A timeout race rejects the caller,
  but the work it raced against keeps running: the losing timer stays armed, and a
  losing loop keeps calling the provider after its job was already recorded as
  failed and a retry started a second pull. Clear the timer in `finally`, and give
  any unbounded loop inside a raced promise its own bound so it stops itself.
  (`syncIntegration`'s 90s race in `syncScheduler.ts`, and the page cap plus
  deadline in `services/square/paginate.ts`.)
- **A batch cap over an unordered query starves the tail.** `slice(0, limit)` on a
  `select()` with no `ORDER BY` is not "the first N this round", it is the same N
  every round, and everything past the cap simply never runs. Order by whatever
  makes the selection rotate (least-recently-attempted) and log when the batch is
  truncated, so growth past the cap shows up in logs instead of as missing data.
  (`prioritizeByStaleness` and `SCHEDULER_BATCH_TRUNCATED` in
  `services/scheduler/index.ts`.)
- **Whatever the rotation sorts on must be written on every path, including the
  skips.** A least-recently-attempted ordering where the skip path never stamps
  `last_attempted_at` is worse than no ordering: the work that can never succeed
  sorts first forever and holds the whole batch, so nothing else runs. If a state
  is dispatchable, dispatching it counts as an attempt. (`setStatus` in
  `syncScheduler.ts`.)
- **A bound a healthy caller can reach is an outage, not a guard.** A page cap
  sized for the common case turns a large but legitimate account into a permanent
  failure, because the throw is classified transient and every retry hits the same
  cap. Size the cheap wall-clock bound for safety and put the page cap far out of
  reach of real data. (`MAX_ORDER_PAGES` vs `MAX_PAGES_PER_ENDPOINT` in
  `services/square/paginate.ts`.)
- **A first run that cannot succeed never bootstraps itself.** A resumable job
  that persists its watermark only on success has no fallback on attempt one:
  if the initial window exceeds the time or page budget, it throws, writes no
  watermark, and the next attempt repeats it exactly. Later syncs degrade
  gracefully, the first does not. Size the initial window against what the
  budget can actually walk for a busy account, not against what sounds
  generous, or persist partial progress. (`FIRST_SYNC_LOOKBACK_MS` in
  `services/square/ingestSquare.ts`.)
- **A date-filtered incremental pull cannot see backdated records.** Resuming
  from `last_success_at` minus an overlap only catches what the provider makes
  queryable within that overlap. An order whose `closed_at` is indexed later
  than the window has already moved past is missed permanently, because nothing
  requests that range again. The overlap sets how much lateness is tolerated,
  so it is a data-completeness decision, not a performance knob. A periodic full
  reconciliation is the only thing that actually closes the hole.
  (`ORDERS_OVERLAP_MS` in `services/square/ingestSquare.ts`; the same applies to
  any DoorDash equivalent.)
- **A partial pull that reports success is worse than a failed one.** Swallowing a
  paging error and continuing records a green sync over silently incomplete data.
  Throw and let the retry budget handle it. Check that the thrown message cannot
  match `isAuthError` in `syncScheduler.ts`, or a transient failure gets
  classified as permanent and never retries.

## Square

- **Catalog items carry category ids, never names.** The names are in
  `relatedObjects` of the same response. Reading a name off the item gives
  `undefined`, and every item is saved as "Uncategorized" with no error. The
  payload types here are `any`, so check Square's own types in the `square`
  package before reading a field. (`categoryNamesById` in
  `services/square/normalizers.ts`.)
- **SDK v37 mishandles `undefined` positional args** — produces malformed URLs with `&&&&`.
  Use the object-form call or pass only required args.
- **OAuth revoke is seller-wide by default.** Square's `/oauth2/revoke` ends every
  token our app holds for that seller, and two restaurants can share a seller, so
  one tenant's disconnect would cut off the other. Send
  `revoke_only_access_token: true`. (`revokeAccessToken` in `services/square/squareClient.ts`.)
- **Line items reference catalog *variation* IDs**, not item IDs. `menu_items.external_id`
  must store the variation ID or order linkage breaks silently.

## React / frontend

- **A stock-photo license does not clear embedded third-party rights.** Before using an
  image in commercial marketing, inspect the final crop for venue names, trademarks,
  recognizable artwork, and identifiable people. Avoid visuals that could imply an
  endorsement even when the image itself is free to use (bug #18 in `bugs.md`).
- **StrictMode double-runs effects** in dev. Every async `useEffect` needs a `cancelled`
  flag checked before `setState`, cleared in cleanup.
- **Stale closures in contexts.** `useCallback`/`useEffect` deps must include `session`
  (or whatever is read from another context), or sign-out leaves stale data.
- **Supabase reports the session again whenever the tab becomes visible.** It sends
  `SIGNED_IN` with a new object for the same user, and `TOKEN_REFRESHED` does the
  same about once an hour. An effect that depends on `session` then runs again, and
  a loading state above the page unmounts it. `AuthContext` keeps the old object
  while the user is the same, so the token on the context's `session` can be out of
  date. Read the token through `currentSession()`. To load something again when the
  user comes back, add `useTabReturns()` to that effect. (`keepSameUser` in
  `components/auth/AuthContext.tsx`, bug #26 in `bugs.md`.)
- **Auth tokens come from `session.access_token`.** `user.getIdToken()` is Firebase API —
  it doesn't exist on Supabase users.
- **Tailwind JIT tree-shakes dynamic class names.** Never build class strings at runtime
  (`bg-${color}-100`); use complete literal class names.
- **`<Navigate>` redirects during render**, before any effect (even `useLayoutEffect`)
  fires. Guarding against a flash of the wrong route must happen during the parent's
  render pass (bug #1 in `bugs.md`).

Full diagnoses and false starts: [`bugs.md`](bugs.md).
