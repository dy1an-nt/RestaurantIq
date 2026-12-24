---
name: verify
description: Check a RestaurantIQ change by running the app the way someone would use it, with test values only. Use after scripts/check.sh passes and before calling a backend or frontend change done.
---

# Verify by running it

First run `bash scripts/check.sh` from the repo root. It proves the code is well-formed. This skill checks the changed behavior. It adds to the hard gates in `RestaurantIQ/CLAUDE.md` and replaces none of them.

Never use a real `.env` here. The backend `.env` can point at the live Supabase project, and starting the server with the scheduler on runs queued jobs against real restaurant data.

## Start the backend with test values

From `RestaurantIQ/restaurantiq-backend`, after `npm ci`:

```bash
npm run build
SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=test \
ANTHROPIC_API_KEY=test TOKEN_ENCRYPTION_KEY=$(printf '0%.0s' {1..64}) \
SYNC_SCHEDULER_ENABLED=false NODE_ENV=development \
FRONTEND_URL=http://localhost:5173 PORT=3001 npm start
```

Variables set on the command line win over `.env`. Keep all of them, so nothing falls back to a real value.

## Exercise the change

1. `curl localhost:3001/health` returns 200.
2. Call the route you changed without a token, then with `Authorization: Bearer x.y.z`. Both return 401 in the `{ data: null, error }` shape. An unknown path returns 404 in the same shape.
3. For behavior behind auth, run the spec that covers it: `npm test -- <pattern>`. If none exists, add one.
4. For a frontend change, run this in `restaurantiq-frontend`, open the page, and take a screenshot:

```bash
VITE_API_URL=http://localhost:3001 VITE_SUPABASE_URL=http://127.0.0.1:54321 \
VITE_SUPABASE_ANON_KEY=test npm run dev
```

## What this cannot prove

There is no local Supabase in this setup, so signed-in pages have no data and no query runs against a real schema. When the change depends on either, say so in the summary and name the check still needed.

Report the commands you ran and their output. Stop the servers when you finish.
