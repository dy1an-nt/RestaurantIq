# Known Limitations

> Honest, current as of Sprint S (pilot readiness). This is the list to set
> expectations with pilot restaurants and to hand any new engineer so nothing
> here is a surprise. Each item links to where it's tracked.

## Data & trust

- **Revenue is menu-item sales, not POS gross.** "Revenue" and "30-Day Revenue"
  are the sum of line items (quantity × item price). Your Square gross total can
  also include tax, tips, discounts, and service fees, so the two **will not
  match exactly**. This is labeled in-product (dashboard note + per-metric
  tooltips) but **not reconciled**. *(Review section 3 #1; Sprint R chose labeling over
  a data-model change.)*
- **Preset analysis windows only.** The Analytics page offers trailing 7, 30,
  and 90-day windows (URL-synced, default 30). Every other surface (dashboard
  KPIs, margins, insights) still uses a trailing 30 days. There is no custom
  date range. A "Last synced" indicator + stale-data warning surface when data
  is old.
- **Most aggregation is computed app-side.** The dashboard heatmap and channel
  margins group raw orders in Postgres (migration 028). At 50,000 orders in 30
  days they answered in about 40 and 55 ms on a laptop, one request at a time.
  That has not been measured on hosted Supabase or under concurrent load. The time still
  grows with the restaurant's order count, because both read every order in the
  window. The other analytics read `daily_summaries` and add it up in Node.
  Numbers and method: [benchmark](benchmarks/aggregations/README.md).
- **AI prompts summarize very large menus.** Insights send one entry per item per
  day up to 1,000 entries. Past that, items are sent as 7-day or 14-day totals,
  and if those do not fit, only the items with the most revenue are listed. The
  forecast plan covers the 300 items with the most projected revenue. The
  forecast table itself lists every item.
- **Invalid order lines are left out.** A line with a negative or non-numeric
  quantity or price, or a price that is not whole cents, is dropped and logged.
  The database rejects such a line, and one rejected line would block the whole
  sync. The order itself is kept.
- **Ingestion is transactional per batch, not per sync.** Each batch of up to
  1,000 orders is saved with its line items or not at all, and the next sync
  picks up the rest. *(Review H3.)*
- **Synced items keep the provider's name and category.** Square and DoorDash
  overwrite both on every sync, so the app does not let owners edit them. This
  still applies after the provider is disconnected. Cost is the owner's and is
  never overwritten.

## Scope

- **One location per account.** No multi-location support.
- **Square is the only working integration.** DoorDash is planned. Its order and
  menu API is only open to approved partners, so new stores can't connect it yet.
  No other POS or delivery integrations.
- **Manual credential entry.** Onboarding takes a Square Location ID + Access
  Token directly (no hosted OAuth redirect flow yet). Tokens are AES-256-GCM
  encrypted at rest.
- **No data export** (CSV/PDF) and **no drill-down** from a summary number to the
  underlying orders yet.

## Operations & platform

- **Rate limiting is in-memory (per backend instance).** With multiple backend
  replicas a user could get up to N× the intended limit. Pin to a single backend
  instance for the pilot, or accept the looser limit. *(Review M4.)*
- ~~**`TOKEN_ENCRYPTION_KEY` is not fail-fast validated at boot.**~~ *Resolved
  2026-07-09:* the startup env schema now rejects a malformed key anywhere and
  requires `TOKEN_ENCRYPTION_KEY` (or `ACTIVE_TOKEN_ENCRYPTION_KEY`) in
  production, so a misconfigured deploy fails at boot instead of on the first
  token operation. *(Review M7.)*
- ~~**No integrated error tracking / uptime monitoring / alerting.**~~ *Resolved
  2026-08-26:* Sentry reports 5xx responses, uncaught exceptions, and unhandled
  rejections (events scrubbed of tokens/JWTs/keys before sending), and a GitHub
  Actions workflow probes `/health` on a 5-minute cron (see the resolution
  caveat below), opening an issue after three consecutive failures. **Both are
  inert until configured** - Sentry needs `SENTRY_DSN`, the uptime check needs
  a `HEALTH_URL` repository variable. Until
  those are set, monitoring is still manual. Setup: `deployment.md` -> Monitoring.
- **Uptime resolution is far coarser than the cron suggests.** The workflow asks
  for a run every 5 minutes; measured over the 60 scheduled runs before
  2026-09-08, GitHub delivered one every 194 minutes on average, with gaps
  ranging from 45 to 339 minutes. Scheduled runs are best-effort and most ticks
  are dropped, so the uptime check is a safety net, not a tight-SLA monitor. An
  external monitor (UptimeRobot / Better Stack) is the higher-resolution option
  if the pilot needs faster alerting.
- **Developer tools gate is client-side.** Sync Health is hidden behind a
  localStorage dev-mode flag (Settings -> Developer), not a server-side role. It's
  a UX guard to keep an engineering page out of an owner's way, not a security
  boundary - the route still loads if reached directly.

## Testing

- **No automated frontend tests yet.** CI gates frontend typecheck, lint, and
  build, but not runtime behavior. Backend unit, integration, HTTP route,
  scheduler, ingestion, encryption, and tenant-isolation tests are CI-gated.
  Exact totals are omitted because the suite changes frequently.

## AI features

- Chat is capped per day and to an 8-turn context window; insights return 3-6
  items, or fewer when one quotes a figure that is not in the sales data. These
  are deliberate cost/quality controls, not bugs.
- The check on AI figures confirms that an amount is in the data. It cannot tell
  when a real amount is quoted for the wrong item or period.
- Chat can only see the last 30 days of sales.
