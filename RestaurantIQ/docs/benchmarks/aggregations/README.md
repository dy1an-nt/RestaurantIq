# Channel margins and dashboard: grouping in Node or in Postgres

Response time of two endpoints before and after migration 028 moved the grouping
of raw orders out of Node and into SQL functions.

Milliseconds per request. Each cell shows run 1 / run 2, 60 requests per run.

| Endpoint | Orders in 30 days | Median before | Median after | p95 before | p95 after | Median change |
|---|---|---|---|---|---|---|
| Channel margins | 1,000 | 23.7 / 21.2 | 11.3 / 11.2 | 27.5 / 25.5 | 13.0 / 15.6 | about 2x faster |
| Channel margins | 10,000 | 212.9 / 192.5 | 18.9 / 18.9 | 256.1 / 208.8 | 21.4 / 20.7 | about 11x faster |
| Channel margins | 50,000 | 1274.5 / 1272.7 | 52.7 / 53.2 | 1384.6 / 1623.6 | 57.8 / 61.6 | about 24x faster |
| Dashboard | 1,000 | 21.4 / 18.7 | 18.7 / 18.7 | 31.0 / 23.8 | 23.8 / 20.5 | barely changed |
| Dashboard | 10,000 | 50.5 / 45.9 | 21.9 / 22.1 | 56.4 / 58.6 | 24.0 / 24.4 | about 2x faster |
| Dashboard | 50,000 | 367.5 / 369.2 | 39.0 / 38.9 | 405.7 / 408.4 | 42.6 / 46.7 | about 9x faster |

At 1,000 orders the dashboard is no faster than the better of the two "before"
runs.

`channel_sales` rounds each line to a whole cent with exact decimal math, so that
items sold by weight add up correctly. An earlier version that used whole numbers
only had medians of 42.8 / 41.7 ms at 50,000 orders, so the rounding costs about
11 ms there.

## What "before" means

"Before" is the Node version with its paging bug fixed, not the code that was
live. The live version stopped at 1,000 rows and sent id lists too long for the
API gateway, so it was fast or failing for the wrong reason. All four runs
returned byte-identical responses, and the totals were checked against SQL.

## How it was measured

- `src/scripts/bench/benchmark.ts` in the backend: compiled server, real sign-in,
  10 warmup requests, then 60 timed requests, one at a time. p95 is nearest rank.
- Apple M3, 8 GB of memory, Node 24.4, Postgres 17.12 in local Supabase. The
  server and the database shared the machine.
- Same generated orders for all runs, 40 menu items per restaurant.
- Raw samples and machine details are in the JSON files here. They record the
  commit plus uncommitted changes, so that commit alone does not contain the code
  that was measured.

## What it does not show

- Hosted Supabase. The old channel margins made 302 database requests one after
  another at 50,000 orders, so network delay would matter. It was not measured.
- Concurrent users.
- A perfectly quiet machine. An unrelated MySQL container was restarting in all
  four runs.
