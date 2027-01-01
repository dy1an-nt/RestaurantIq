# Bug Log — RestaurantIQ

A running record of every notable bug found during development: what broke, how it was diagnosed, what fixed it, and what the pattern tells you. Organized by category rather than chronology.

---

## React & Frontend

### 1. Flash of onboarding screen on login

**Symptom.** After signing in, the screen would briefly flash the "add your restaurant name and address" onboarding form before landing on the dashboard.

**Diagnosis.** When the Supabase session changed from `null` to a valid session, `RestaurantContext` was in state `{ loading: false, restaurant: null }` — the settled state from when the user was logged out. React re-rendered the component tree with this stale state before the `useEffect` had a chance to fire and reset `loading` to `true`. `RequireRestaurant` saw `loading: false` and `restaurant: null` and immediately rendered `<Navigate to="/onboarding" />`. Because `<Navigate>` changes the URL *during the render phase*, the redirect committed before any effects ran.

**First attempt (wrong).** Added a `useLayoutEffect` to reset `loading = true` when the session appeared. `useLayoutEffect` fires before paint, so we assumed it would prevent the flash. It didn't — `<Navigate>` changes the router state during the render itself, not during paint. By the time the layout effect fired, the URL had already changed to `/onboarding`.

**Fix.** Used React's "setState during render" pattern in `RestaurantProvider`. When the component detects that `session.user.id` has changed to a non-null value mid-render, it calls `setLoading(true)` immediately. React sees the setState call, discards the current render, and re-renders the provider before rendering any children. `RequireRestaurant` therefore only ever renders with `loading: true` when a new session has appeared — it never sees the stale `loading: false, restaurant: null` combination.

**Lesson.** `useLayoutEffect` fires before paint, but after render. `<Navigate>` fires *during* render. If you need to prevent a child from seeing an intermediate state, you must act during the parent's render pass — not after it.

---

### 2. Always-loading UI (infinite skeleton)

**Symptom.** If a user landed on the Insights page during a race condition around sign-in, they saw an animated loading skeleton that never resolved.

**Diagnosis.** The `useEffect` that fetched insights had an early-return guard: `if (!session) return;`. When the session was absent, the effect returned without calling `setState`. The component's initial state was `{ status: 'loading' }`, so with nothing to change it, the loading state persisted forever.

**Fix.** Made the no-session path explicit: `setFetchState({ status: 'error', message: 'Not authenticated.' })`. Every code path through the effect now calls `setState` exactly once.

**Lesson.** An "always-loading" UI almost always means a `useEffect` code path that returns early without updating state. If your initial state is `loading`, every branch must eventually transition out of it.

---

### 3. Optimistic UI race condition in alerts

**Symptom.** If a user clicked "Mark read" on a single alert while "Mark all read" was in flight, both requests would hit the server. The per-item rollback could then restore stale state — the list would momentarily resurrect already-read alerts.

**Diagnosis.** The `isMarkingAll` guard flag was set *after* the optimistic state mutation. Between the mutation and the flag assignment, React could re-render, and a concurrent click handler would find `isMarkingAll === false` and proceed.

**Fix.** Reordered: set `isMarkingAll = true` before the optimistic mutation, and added the `isMarkingAll` guard symmetrically to the per-item handler.

**Lesson.** Acquire your lock before touching shared state, not after. Same rule as a mutex — if you set the flag after publishing the effect, you haven't protected anything.

---

### 4. PostgREST embeds return arrays, not objects

**Symptom.** Every insight Claude generated used `menu_item_name: "Unknown"` instead of the actual item name. No error was thrown.

**Diagnosis.** The Supabase query used PostgREST's embed syntax: `select('*, menu_items(name, category)')`. The TypeScript type assumed `row.menu_items` was `{ name: string } | null`. At runtime, PostgREST serializes *every* embedded relation as an array regardless of FK cardinality. So `row.menu_items` was actually `[{ name: 'Burger' }]`, and `row.menu_items?.name` evaluated to `undefined`. The code silently substituted `'Unknown'` for every item name before sending data to Claude.

**Fix.** Changed the TypeScript type to `{ name: string; category: string }[] | null` and unwrapped with `[0]` at the read site.

**Lesson.** PostgREST doesn't collapse single-row embeds into objects — it always returns arrays. Never hand-write the TypeScript type for a PostgREST query; derive it from a real fixture response or use the generated Supabase types. `tsc --noEmit` in CI caught this one at compile time.

---

### 5. Tailwind JIT tree-shakes dynamic class names

**Symptom.** Category color chips on insight cards rendered with no background or text color — the Tailwind classes were missing from the compiled CSS.

**Diagnosis.** The early version constructed class names dynamically: `` `bg-${category}-100 text-${category}-800` ``. Tailwind's JIT scanner reads source files as text at build time and emits only the class names it can find as literal substrings. A dynamically constructed string is never a literal substring — so those classes were never emitted.

**Fix.** Replaced with a `CATEGORY_CONFIG` record mapping each category to a full, precomposed class string: `{ chip: 'bg-blue-100 text-blue-800' }`. Verbose, but the only way to make static analysis work.

**Lesson.** Tailwind's JIT is a static analysis tool, not a runtime system. Any class name that isn't a complete literal string in your source won't make it into production CSS.

---

### 6. Landing page unreachable

**Symptom.** The landing page at `/welcome` was never shown to anyone. Logged-out users visiting `/` were sent to `/login`; the catch-all `*` route redirected everything else to `/`.

**Diagnosis.** The `/` route was wrapped in `ProtectedRoute`, which redirected unauthenticated users to `/login` — never to `/welcome`. No other route or link pointed to `/welcome`. The landing page existed but had no entry point.

**Fix.** Added a `SmartHome` component at `/`: renders `<Landing />` if the user is not authenticated, `<AppLayout><Dashboard /></AppLayout>` if they are. `/welcome` now redirects to `/`.

---

## Backend & API

### 7. Chat white screen — mismatched property name across service boundary

**Symptom.** User typed a question, saw the three-dot loading indicator, and then the page went white.

**Diagnosis.** `chatService.ts` returned `{ assistantMessage, usage }`. The route handler passed this object directly as the `data` field of the response. The frontend expected `{ message, usage }` — the same shape used by every other endpoint. `message` was `undefined`. The undefined value was pushed into the messages array. `MessageThread` crashed trying to read `.role` off `undefined`.

**Fix.** Added an explicit translation at the route boundary: `const { assistantMessage, usage } = result; res.json({ data: { message: assistantMessage, usage } })`.

**Lesson.** Service-internal property names and wire format property names should be treated as separate concerns with an explicit translation step at the boundary. Returning service objects directly couples your API contract to whatever the implementer happened to name a variable.

---

### 8. `dotenv.config()` loaded after imports, API key was `undefined`

**Symptom.** The Anthropic SDK threw at import time because `process.env.ANTHROPIC_API_KEY` was `undefined`.

**Diagnosis.** Node evaluates ES module imports eagerly, in order, before any imperative code runs. The service file constructed the Anthropic SDK client at module load time. `dotenv.config()` was called in `server.ts` — but `server.ts` imported the service file first, so the SDK constructor read the env var before `dotenv` had populated it.

**Fix.** Moved SDK construction inside the function body, so it happens on first call — by which point `server.ts` has definitely run `dotenv.config()`.

**Lesson.** Any code that reads `process.env` at module load time is fragile. Prefer reading env vars at call time (lazy initialization), not at import time. The same pattern applies to database clients, loggers, and anything else that reads config on construction.

---

### 9. Advisory lock released immediately through PostgREST

**Symptom.** The distributed scheduler's leader election appeared to work but every instance immediately lost the lock — no leader ever held it for more than one tick.

**Diagnosis.** The initial implementation used the Supabase JS client to call `pg_try_advisory_lock`. Supabase JS talks to Postgres through PostgREST over HTTP — each query is a stateless round-trip through a connection pooler. A session-level advisory lock is bound to a single Postgres session; the moment that session is returned to the pool, the lock is released. The lock was acquired and released on every call.

**Fix.** Leader election uses a dedicated raw `pg.Client` that holds a single Postgres session for the entire process lifetime. This is the one place in the codebase that bypasses Supabase JS — because the feature is fundamentally session-scoped.

**Lesson.** Session-level Postgres features (advisory locks, temporary tables, `SET LOCAL`) cannot be used through a connection pooler or an HTTP adapter. Know when you need a dedicated, persistent connection.

---

### 10. Infinite retry loop in the sync scheduler

**Symptom.** A single failed sync job would be re-dispatched on every scheduler tick indefinitely, flooding the job table with duplicate attempts.

**Diagnosis.** The retry logic created a *new* `sync_jobs` row for each retry attempt. The original row remained in `pending_retry` status. The due-retry query filtered on `status = 'pending_retry'`, so the original row was returned on every tick and re-dispatched every time — regardless of whether the retry had already been picked up.

**Fix.** Retries continue their own job row. The executor receives the existing `job.id` and calls `markRunning`, which flips the row from `pending_retry` to `running`. Because the query filters on `status = 'pending_retry'`, a running row is no longer returned. A regression test was added to cover this case.

**Lesson.** When the failure mode of a bug is unbounded repetition (infinite loops, infinite re-dispatch), the root cause is almost always a state transition that never terminates — a row that never leaves the state that causes it to be re-selected. Design job queues so a row can only be re-selected when it is explicitly in a waiting state.

---

### 11. Alerts CHECK constraint — existence ≠ correctness

**Symptom.** Adding new alert types to the `CHECK` constraint silently failed. The new values were rejected at runtime even though the migration appeared to succeed.

**Diagnosis.** The migration used `IF NOT EXISTS` to guard the `ADD CONSTRAINT` statement. A constraint named `alerts_type_check` already existed — from an earlier migration with only three allowed values. The guard saw the name and skipped the `ADD`, leaving the old, narrower constraint in place.

**Fix.** Changed the migration pattern to `DROP CONSTRAINT IF EXISTS alerts_type_check; ALTER TABLE ADD CONSTRAINT alerts_type_check CHECK (...)`. Drop-then-add forces the constraint into its correct shape regardless of prior state.

**Lesson.** `IF NOT EXISTS` answers "does a thing with this name exist?" It does not answer "is the existing thing correct?" For schema objects that can change shape, drop-then-create is more robust than create-if-missing.

---

### 12. NOT NULL column on a non-empty table

**Symptom.** Adding a `dedup_key TEXT NOT NULL` column to the alerts table failed because existing rows would violate the constraint.

**Fix.** Three-step migration: (1) add the column as nullable, (2) backfill existing rows (`UPDATE alerts SET dedup_key = id::text WHERE dedup_key IS NULL`), (3) add the `NOT NULL` constraint. This is the standard safe pattern for adding a required column to a live table without locking it.

---

## Deployment

### 13. Railway build failed — `tsc: not found`

**Symptom.** Railway builds failed immediately with `tsc: command not found`.

**Diagnosis.** Railway's default Nixpacks build runs `npm ci --omit=dev` (skipping devDependencies) before the build step. TypeScript is a devDependency. So `tsc` was unavailable when the build script ran.

**Fix.** Added `nixpacks.toml` specifying `npm ci` (full install including devDeps) followed by `npm run build` followed by `npm start`. This overrides Nixpacks's production-install default.

**Lesson.** Build tools (TypeScript, esbuild, webpack) are typically devDependencies. Any deploy platform that strips devDeps before building will break unless you explicitly configure it not to.

---

### 14. Vercel 404 on direct navigation to any route except `/`

**Symptom.** Navigating directly to `/analytics`, `/chat`, or any other route in the deployed app returned a 404.

**Diagnosis.** Vite builds a single-page application — there is no file at `/analytics` on disk. When Vercel receives a request for `/analytics`, it looks for a file at that path, finds nothing, and returns 404. Client-side routing only works after the initial `index.html` is loaded and React Router takes over.

**Fix.** Added `vercel.json` with a catch-all rewrite: `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }`. Every request is served `index.html`; React Router then reads the URL and renders the correct page.

**Lesson.** SPA routing requires the server to serve `index.html` for every path. On Netlify this is `_redirects`; on Vercel it's `vercel.json` rewrites; on nginx it's `try_files $uri /index.html`. Not knowing this is one of the most common first-deploy surprises.

---

### 15. Frontend calling `localhost:3001` in production

**Symptom.** Every API call failed silently in the production Vercel deploy.

**Diagnosis.** The API base URL was read from `VITE_API_URL` with a fallback to `http://localhost:3001`. The env var was not set in Vercel's environment settings, so the fallback was baked into the compiled bundle. All API calls hit localhost from users' browsers and failed immediately.

**Fix.** Set `VITE_API_URL=https://restaurantiq-production-5c1c.up.railway.app` in Vercel's environment variables and redeployed.

**Lesson.** Vite bakes env vars into the bundle at build time — `import.meta.env.VITE_*` is substituted statically. If the var isn't set in the build environment, the fallback is what ships. Always verify env vars are set in the deploy platform before testing a production build.

---

## Data & Schema

### 16. Margin showing 100% for uncosted items

**Symptom.** Menu items with no cost entered showed a 100% profit margin on the margin analysis dashboard.

**Diagnosis.** The margin calculation divided `(price - cost) / price`. When `cost_cents` was `null`, JavaScript coerced it to `0`, making every item appear fully profitable.

**Fix.** Added a `cost_known` guard: items where `cost_cents IS NULL` are excluded from margin calculations and rendered with a "Missing cost" badge instead. `null` cost and `$0` cost are treated as distinct states throughout.

**Lesson.** `null` means "unknown," not `0`. Never coerce nulls to numeric zero in financial calculations — the failure mode is confidently wrong numbers, which is worse than showing nothing.

---

### 17. PostgREST embed shape, part two — the documented workaround became the bug

**Symptom.** Every alert title showed a raw UUID instead of the dish name ("`ca8b9cc4-…` revenue down 33% this week"), and the Analytics "Top Items by Revenue" list rendered dollar amounts with blank labels. No errors anywhere — both surfaces degraded silently. Found while capturing README screenshots; a React duplicate-key warning (`key={r.name}` with every name `""`) was the only signal.

**Diagnosis.** Bug #4 established the lesson "PostgREST always returns embeds as arrays" — and that lesson, encoded in a code comment, was copied into `alertsService.ts` and `analytics.ts` along with the `row.menu_items?.[0]?.name` unwrap. But with the current Supabase client, a many-to-one embed (`daily_summaries → menu_items` via FK) comes back as an **object**, not a one-element array. Array-indexing an object returns `undefined`, and both call sites had a silent fallback (`?? itemId`, `?? ''`) that swallowed the failure. Meanwhile `chatDataContextBuilder.ts` — written later — already handled both shapes, which is why AI Chat showed correct names while Alerts showed UUIDs.

**Fix.** Both sites now accept either shape: `Array.isArray(embed) ? embed[0] : embed`, with the TypeScript type widened to `T | T[] | null` and the misleading comments corrected.

**Lesson.** Two, really. First: a "lesson learned" written into a comment is code too — it propagates by copy-paste and goes stale just as silently. The embed shape depends on how the client detects FK cardinality, so the only safe read is one that tolerates both. Second: `?? fallback` on a data-mapping path hides structural failures; the UUID titles shipped because the fallback made the failure look like data instead of a bug. Fail loudly (or log) when a join you asked for comes back unreadable.

---

### 18. Free stock photo still carried visible venue branding

**Symptom.** A licensed cafe photo selected for the landing-page carousel visibly included a venue name, logo, and branded publications. The image was free to use, but the final marketing surface could still imply an endorsement by businesses that had not approved RestaurantIQ.

**Diagnosis.** The source-image review stopped at copyright permission. Pexels licensed the photograph itself, but that license did not clear every trademark, artwork, property, or endorsement issue inside the photograph.

**Fix.** Replaced the image with a brand-free cafe interior, reviewed the final crop at full resolution, and labeled carousel captions as illustrative. The asset manifest now records the source, photographer, transformation, and rights-review caveat.

**Lesson.** Copyright permission is only one part of visual-asset clearance. Inspect the exact shipped crop for third-party marks and identifiable people, and avoid imagery that could suggest an unaffiliated venue endorses the product.

### 19. Every catalog sync reset item costs to $0

**Symptom.** A cost entered in the app would return to $0 after the next Square or DoorDash sync. Found by reading the ingestion code, then reproduced with a test.

**Diagnosis.** Both normalizers set `cost_cents: 0` because neither provider supplies a cost. `upsertCatalog` upserts the whole row, and on conflict Postgres updates every column in the payload, so the placeholder replaced the owner's number.

**Fix.** Removed `cost_cents` from `MenuItemRow` and both normalizers. The upsert no longer names the column, so existing costs stay and new items start with no cost.

**Lesson.** A sync row should carry only what the provider knows. A placeholder is harmless on insert and destructive on update. Costs that were already reset cannot be recovered from the database, because no cost history is kept.

---

### 20. One item sold by weight lost the line items of a whole sync

**Symptom.** Found in a database audit, by running the real ingest code against a local Postgres. Three orders were synced, one with quantity `0.5`. The sync failed with three orders stored and no line items. The retry reported success with 0 new orders, and the line items never arrived.

**Diagnosis.** Two faults combined. `order_items.quantity` was an integer, so Postgres rejected the whole line-item insert. The orders had already been saved by an earlier request, and the retry skipped every order that already existed. The docs said a re-run repaired this. It did not.

**Fix.** Migration 032 makes quantities `NUMERIC` and adds `ingest_orders`, which saves orders and lines in one transaction and adds lines to any stored order in the batch that has none.

**Lesson.** Idempotent is not the same as self-healing. A retry that skips what exists has to check that what exists is complete.

---

### 21. Every sync erased the oldest day of sales history

**Symptom.** Found in a code review, then reproduced with tests. Daily totals older than 30 days went missing or came out too low, so the 90-day view undercounted. In a simulated 45 days of daily syncs, all 15 days that were 30 or more days old were gone.

**Diagnosis.** Each sync rebuilt `daily_summaries` from orders placed after "now minus 30 days", an instant partway through a day. It then replaced and pruned rows by date, so that first day was rewritten from only its later orders, or deleted if it had none. The window moves forward daily, so each day was damaged as it reached the edge and never rebuilt. The existing tests set the clock to midnight, the one time the first day is whole.

**Fix.** `recomputeRange` takes dates instead of instants and reads from midnight to the next midnight, so it cannot be given part of a day. The new tests set the clock to 15:30. The orders were never touched, so migration 033 recalculates the damaged totals from them.

**Lesson.** When a write replaces a whole bucket, the read that feeds it has to cover the whole bucket. A test clock set to a round value can hide the boundary it is meant to check.

---

### 22. A token refresh could undo a disconnect

**Symptom.** Found in a database audit. Disconnecting Square while a sync was refreshing its token left the account connected, with a new token stored. The new token also stayed valid at Square, because the disconnect had only revoked the old one.

**Diagnosis.** `ensureFreshToken` read the row, waited on the provider, then updated the row by `id` alone and set the connected flag to true. Whatever the owner did during the wait was overwritten. A refused refresh had the same fault in reverse and could disconnect an account that had just been reconnected. Tracing it exposed a second bug: `/connect` kept the previous expiry and refresh token when the form sent none, so a token pasted in after an expiry was treated as expired on the next sync, and the account was disconnected again.

**Fix.** The update now applies only if the row is still connected and holds the token that was read. It compares the random IV at the start of the encrypted value, because a filter ends up in the request URL and must not contain the token. If the row has changed, the owner's choice stands, the unused token is revoked, and the sync is retried. `/connect` now replaces the expiry and refresh token every time.

**Lesson.** A row read before a network call is out of date by the time the call returns. The write has to say what it expects to find.

---

### 23. Larger menus got false alerts and low totals

**Symptom.** Found in a database audit. A restaurant with about 34 items selling every day got analytics for only part of its sales. In a test with 1,200 items selling steadily, items were reported as having "zero sales this week". Insights and advisor chat had the opposite fault with orders: on one test restaurant they would have reported 42,114 orders when there were 17,400.

**Diagnosis.** Two separate causes. The Supabase API returns at most 1,000 rows and reports no error, and margins, insights, forecasts, alerts, menu stats and chat each read `daily_summaries` in one request. Whatever was cut off looked like no sales. The scheduler, sync metrics and chat message counts read other tables the same way. The order totals came from adding up `total_orders`, which is counted per item, so an order with three items counted three times.

**Fix.** Reads that need every row use `selectAllPaged`. Totals that Postgres can work out come from SQL functions (migrations 034, 035 and 037), including the real number of orders per day. With complete data the AI prompts could outgrow the model's limit, so a large menu is summarized before it is sent.

**Lesson.** A total that is too low still looks like a total. Test any read of a growing table with more than 1,000 rows. Before adding up a stored count, check what one unit of it means.

---

### 24. Steady items were reported as falling

**Symptom.** The dashboard marked seven of 13 items "Declining" when two had really dropped by 20%. Alerts said Mushroom Risotto was down 26% in a week when its full days were up 14%. The forecast projected 58 units for an item that sells a steady 70 a week.

**Diagnosis.** These features compared periods of different lengths. The dashboard trend set about 13 days against the 17 before them. Alerts compared 7 days with 7, but the newer 7 included today, which had only just started in UTC and had no sales yet. The forecast ended its history with today, so its last 7 days were short and its trend line bent down at the end. The AI insights, advisor chat and marketing copy had the same fault. Marketing also split the rows in half instead of the dates, so an item that sold on fewer days lately was not called down, and could even be called "trending up".

**Fix.** The trend compares the last 14 full days with the 14 before, and alerts compare the last 7 full days with the 7 before. The forecast reads the 28 full days before today. Today is in none of them. Insights send the 30 full days before today, marketing uses the same 14-day periods as the dashboard trend and claims none until sales go back 28 days, and chat still gets today but marked as unfinished. The "zero sales" alert still checks today, so it never claims an item has stopped selling on a day it sold.

**Lesson.** Before comparing two totals, check that they cover the same amount of time. Test with a steady seller and no sales today, because a full set of test days hides the fault.

---

### 25. The AI quoted sales figures that were wrong

**Symptom.** Checked against real sales, insights said Wagyu Burger had grown from $188,600 to $315,800, up 67%. It had grown from $2,156 to $2,520, up 17%. The forecast summary gave next week's total as $641 when the table under it added up to $6,951. Chat called a week that was up 2.4% a 5.9% drop. Marketing captions claimed "hand-breaded" chicken and "81 people got it right last month". Separately, the forecast for a dish with identical sales every week moved between 7.7% down and 10.4% up depending on the weekday it was run.

**Diagnosis.** The prompts sent rows in cents and left Claude to add, compare and convert them. It gets short copies right and long sums wrong. Telling it not to add was not enough. An example impact in the insights prompt was itself a worked-out figure, so the model kept working them out. Asked what one dish sold in a week it had no total for, chat made up a figure for each day. Marketing was given order counts it had no use for, and told to write with "urgency or a relaunch angle" when sales fell. The forecast drew one straight trend line through the days, so busy weekends near the end of the window looked like growth.

**Fix.** `salesFigures.ts` works out every total, average and change and writes them in dollars. Chat can ask for the total of any dates, for the restaurant or one dish, through the `total_sales` tool. `figuresNotIn` checks each dollar amount and percentage against the data. An insight that fails is dropped, and a chat answer that fails goes back to Claude to correct. Marketing gets only the trend, kept apart from the captions, and may not describe ingredients or preparation. The forecast now fits a usual level for each weekday along with the trend.

**Lesson.** Give a language model finished numbers and check what it quotes against them. Read its answers next to the real figures, because a wrong amount is written just as confidently as a right one.

---

### 26. Coming back to the tab cleared the page

**Symptom.** Found while trying the marketing page on the live site. An owner who copied one caption, pasted it into Instagram and came back found the other captions gone. A half-typed chat message was lost the same way. On the same page, promo ideas offered sandwiches and dips that are not on the menu, and one hashtag was "#comfort food", which posts as "#comfort".

**Diagnosis.** Supabase sends `SIGNED_IN` with a new session object each time the tab becomes visible. `RestaurantContext` loads the restaurant again when `session` changes, and `RequireRestaurant` shows "Loading…" in place of the page while it does, which throws away the page's state. The promo ideas were invented because the prompt asked for bundles without saying what else the restaurant sells. Sending the names fixed that and caused a new fault: the model guessed the other prices, and once offered a bundle for $26 that costs $23.75 bought separately.

**Fix.** `AuthContext` keeps the same session object while the user is the same. Requests already read the current token from Supabase. The unread alert count had been updating only because of the reload, so it now checks again by itself through `useTabReturns`. Marketing now gets the names of the other menu items, and gives deals only as an amount or a percentage off. An idea that quotes more than the item's own price is dropped. Spaces and punctuation are removed from hashtags.

**Lesson.** Leave the tab and come back when testing a page that holds unsaved work. After giving a model new information, read its answers again for what it now makes up.
