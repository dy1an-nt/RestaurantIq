# Public demo

"View demo" on the landing page, or a direct link to `/demo`, opens a sample
restaurant in the real app without an account. The data is made up, the AI
answers are saved examples, and nothing can be changed.

## Turn it on or off

Set `DEMO_ENABLED=true` on the backend, exactly as written, and restart it. On boot it creates the
sample restaurant, a user row that nobody can sign in as, and 91 days of orders
in the database that `SUPABASE_URL` names. No migration is needed.

Set it back to `false` to close the demo. The sample rows stay in the database
but nothing can reach them. To remove them, delete the auth user
`demo@example.test` in Supabase. Its restaurant and orders go with it.

While the demo is off, `/demo` says so and offers a sign-up link.

If the log shows `DEMO_REFRESH_FAILED` with a message that the email is taken,
someone has signed up as `demo@example.test`. Delete that user and the next check
creates the right one.

## How it works

| Part | Where |
|---|---|
| Access. A fixed public token opens one restaurant, for `GET` and `HEAD` only. Every other method gets a 403 before it reaches a route | `restaurantiq-backend/src/middleware/demo.ts` |
| Sample menu and orders, generated from the date so every run gives the same day | `restaurantiq-backend/src/services/demo/demoDataset.ts` |
| Saved AI answers. The wording is fixed and the figures come from the sample orders | `restaurantiq-backend/src/services/demo/demoCopy.ts` |
| Daily refresh. It adds missing days through the real ingestion code | `restaurantiq-backend/src/services/demo/refreshDemo.ts` |
| Demo session in the browser. It lasts for one tab | `restaurantiq-frontend/src/lib/demo.ts` |

The refresh runs at boot and checks again every 10 minutes, so a server that has
been asleep catches up when it wakes.

## Rules to keep

- A `GET` route must not change data or call Claude. The demo relies on this. The
  one exception, `GET /api/insights`, checks `isDemoRequest` first.
- Do not mark Square or DoorDash as connected on the sample restaurant. The sync
  scheduler would try to sync it, and the app would claim a connection that does
  not exist.

## Limits

- All visitors share one allowance of 240 requests a minute.
- Render's free plan sleeps when idle, so the first visit can take up to a
  minute. The `/demo` page shows a waiting message until the server answers.
