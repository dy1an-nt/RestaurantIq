# RestaurantIQ

Restaurant analytics and marketing SaaS. Syncs with POS systems (Square) and delivery apps (DoorDash), surfaces menu analytics, and generates AI-powered marketing copy.

## Project Overview

**Shipped scope.** The original MVP was menu analytics plus marketing copy. The
product has grown past that, so do not treat anything below as out of scope
without checking `restaurantiq-backend/src/routes/` and
`restaurantiq-frontend/src/pages/` first.

- Square POS + DoorDash ingestion into unified order data, on a background sync
  scheduler with leader election and retry
- Analytics dashboard: top/bottom items by revenue, margin, time-of-day heatmaps, week-over-week trends
- Channel margin and delivery economics
- Alerts: item not selling, trending down 20%, new top performer
- AI insights via Claude API: persisted recommendations on what to promote, cut, or reprice
- Advisor chat over the restaurant's own data
- Marketing copy generation: social captions, promo ideas based on item performance

**DoorDash is not production-verified.** The Marketplace order and menu endpoints
are partner-gated, so `services/doordash/doordashClient.ts` talks to a
configurable base URL and, in mock mode, returns a deterministic fixture set.
Square is the integration with a real sandbox behind it. Do not write docs or
copy that imply a live DoorDash merchant connection.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React + Tailwind + Recharts + Vite |
| Backend | Node.js + Express |
| Database | PostgreSQL (Supabase) |
| AI | Anthropic Claude API |
| Hosting | Vercel (frontend) + Render (backend, `render.yaml` at repo root) |

## Operating Discipline

These rules encode how the strongest sessions on this project worked, written down
as procedure so quality does not depend on which model runs the session. They bind
the **main session** as much as any subagent. Follow them mechanically, especially
when a step feels unnecessary. That feeling is exactly what they exist to override.

### Before the first edit of a session

- Read `docs/sharp-edges.md` in full. It is short and it pays for itself on almost every task.
- If the task names a file, read that file **and its immediate neighbors** (route ↔
  controller ↔ service, or page ↔ context) before proposing anything.

### Before any edit

- **Read the file you are editing, in this session, first.** Never edit from memory
  of a file or from what another file implies about it.
- **Use the shared helper, then copy the newest pattern.** Check the **Shared
  helpers** list in `docs/sharp-edges.md` and call the helper that covers the
  job. For the rest of the shape, match the most recently written file of the
  same kind (`git log -1 --format=%cs -- <file>` dates it). A file that still
  hand-rolls a shared helper is a cleanup target: list it as a suggestion and
  build from the helper instead. Consistency is a feature of this codebase;
  novel structure needs a stated reason.
- **Never invent an API.** Before calling any function, endpoint, or library method
  not read in this session: read its definition, or confirm the dependency exists in
  `package.json`. If it can't be verified, say so instead of guessing.

### Scope

- Smallest diff that solves the stated problem. No drive-by refactors, renames,
  formatting churn, or "while I'm here" fixes. List those as suggestions instead.
- If a second bug surfaces mid-task, report it; don't silently expand the diff.

### Hard gates before claiming done

Work is not done until every line below is true. If a gate failed or couldn't run,
the summary must say so explicitly. "Should work" is a banned phrase.

1. `npx tsc --noEmit` exits 0 in every package touched
   (`restaurantiq-backend/`, `restaurantiq-frontend/`).
2. `npm run lint` exits 0 in every package touched. Both packages run ESLint with
   `--max-warnings 0`, so a warning is a failure.
3. Backend changes: `npm test` passes. Run the whole suite, it is fast. If the
   change touches auth, tenant scoping, money, tokens, or the sync scheduler,
   assume a spec already exists under `src/**/__tests__/` and go find it. A
   behavior change needs a test added or changed, not just a green run.
4. Frontend changes: `npm run build` exits 0. `tsc --noEmit` alone does not catch
   a broken Vite build.
5. The changed flow was **exercised, not just compiled**: hit the endpoint with
   `curl`, load the page. If it wasn't run, the summary states exactly what
   wasn't run and why.
   Visual changes also need the screenshot check under **Design Guidelines**.
6. The full diff was re-read top to bottom after the last edit.
7. Invariants re-checked against the diff: tenant scoping present, `{ data, error }`
   shape intact, money still integer cents, any migration numbered + idempotent.
8. Schema changes went through the tracked runner (the `/migrate` skill), not the
   Supabase SQL editor. `docs/migrations.md` forbids hand-applied SQL for
   production. If SQL was applied by hand anyway, the summary says so in its own
   paragraph, every time, and says why the runner was not used.

### Reporting

- Lead with the outcome ("Fixed X; the cause was Y"), then supporting detail.
- Quote real command output for claims; paraphrased test results don't count.
  Failures are reported as failures, not softened.

### When stuck

- Two failed attempts at the same fix = stop. Re-read the actual error text and
  `docs/sharp-edges.md`, then re-derive the cause from evidence before attempt
  three. Never loop on variations of a guess.
- Prefer answering questions with `grep` / reading / `curl` over asking the user.
  Ask only for genuinely user-owned decisions: product scope, spending money,
  destructive or irreversible operations.

## Database Schema

[`docs/schema.md`](docs/schema.md) is canonical, and the numbered files in
`restaurantiq-backend/migrations/` are the ground truth behind it. Read the
relevant migration before writing a query or a new migration. Do not trust a
table list pasted into an instruction file, including this one, because that is
exactly the copy that goes stale.

The invariants outlive any particular table:

- Every tenant-scoped table carries `restaurant_id`, and every query filters on it
- Money is integer cents at rest and in transit, never a float
- Square and DoorDash OAuth tokens are AES-256-GCM encrypted at rest
- Migrations are forward-only, numbered, and idempotent

## Agent Team System

Seven sprint roles (architect → backend + frontend → security → QA → devops →
teaching), filled by the six definitions in `.claude/agents/`: `qa-agent` runs
twice, once with a security brief and once for functional QA. Orchestrated from
the main session as the message bus.
The full playbook lives in the **`/sprint` skill** (repo-root
`.claude/skills/sprint/SKILL.md`). It covers agent roles, goal formats, workflow
order, and the orchestration protocol (self-contained prompts, contracts pasted
verbatim, tsc gate before QA, findings loop, close-out). Invoke that skill
before launching any sprint; never run a sprint from memory of it. Agent
definitions live in `.claude/agents/`. Migration authoring/applying procedure is
the **`/migrate` skill** (backed by `docs/migrations.md`).

### Lightweight path for small fixes

The full pipeline is for sprints. For single-file bug fixes, doc updates, and
small refactors, work **directly in the main session, with no subagents**,
holding yourself to the Operating Discipline gates above plus the invariants in
the relevant build agent's definition (`.claude/agents/backend-agent.md` /
`frontend-agent.md`). The QA spot-check is also yours: run the **`/qa-sweep`
skill** (the QA agent's grep sweep: `console.log`, float math on money,
`req.user` scoping, `useEffect` cancellation) over what you touched before
calling it done. Spawning agents costs real usage; spend it where isolation or
an adversarial second reader actually adds something. One exception is not
negotiable: anything touching auth, tenant scoping, or money handling gets a
real `qa-agent` security pass regardless of size.

## Design Guidelines

These apply to every change that affects what a user sees.

### Corner radius and shapes

1. Use different corner radii for components of different sizes.
2. Adjust inner corner radii based on the outer corner radius and spacing.
3. Don't make all buttons and tags pill-shaped.
4. Keep the corner radius consistent for components of the same type.

### Spacing and white space

5. Prioritize these pixel spacings: 4, 8, 12, 16, 24, 32, 48.
6. Spacing within a group should be smaller than spacing between groups.
7. Text must not sit flush against card edges.
8. Avoid large areas of pointless white space.

### Alignment and layout

9. Strictly align headings, body text, icons, and buttons.
10. Standardize icon size, stroke weight, and text spacing.
11. Use indentation to distinguish menu levels.
12. Don't make all content into cards of the same size.

### Typography and information hierarchy

13. Every section needs a clear visual focal point.
14. Avoid bolding all text at once.
15. Secondary text should be de-emphasized but still clearly readable.
16. Highlight key numbers and align numbers consistently.

### Color and decoration

17. Don't default to blue-purple gradients and glow effects.
18. Don't give every icon a colored background.
19. Reduce nested cards and redundant borders.
20. Keep shadows soft and natural; avoid heavy shadows.
21. Don't rely on color alone to distinguish different states.

### Product identity

22. Avoid cookie-cutter homepage design templates.
23. Choose a design style based on the product's purpose.
24. Use real content; don't make up data and features.
25. Keep the brand, typography, and interaction style consistent.

### Visual check before delivery

Checking the code is not enough to call a visual change done.

1. Open the changed pages in a browser and take actual screenshots at computer,
   tablet, and phone sizes.
2. Check each screenshot for corner radius, spacing, alignment, visual focal
   points, decoration, information density, color, multi-screen adaptation, and
   product identity.
3. Fix any issues you find, then take new screenshots and check again.

## Code Conventions

- All monetary values stored and passed as cents (integers), formatted for display only
- API responses: `{ data: ..., error: null }` or `{ data: null, error: "message" }`
- restaurantId always required on protected routes (no multi-tenant leakage)
- Tailwind only, no custom CSS files
- Recharts for all data visualizations
- No console.log in committed code
- No em dashes in any prose written for this repo: docs, README, commit messages, PR descriptions, code comments, and user-facing copy. Use a period or a comma. Parentheses and en dashes are not a workaround; if a thought needs separation, end the sentence. The `/unslop` skill carries the full prose rules
- Code comments explain why the code is the way it is now. Sprint numbers, review ids, and how the code got here belong in git history and `docs/archive/`
- Known pitfalls live in `docs/sharp-edges.md` (canonical) with full war stories in `docs/bugs.md`. New pattern-level bugs get recorded there, not in agent definitions
