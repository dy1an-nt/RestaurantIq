# Review instructions

Failure in this repo means one restaurant sees another's data, or a money figure is wrong. Either is always Important.

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so, so every case gets fixed. Known patterns are in `RestaurantIQ/docs/sharp-edges.md`.
- Every tenant-scoped query filters on the caller's restaurant from `requireRestaurant()`, never on an id the client sent.
- Money stays integer cents. Provider tokens stay encrypted at rest and out of logs.
- When the sync scheduler changes, check that a partial pull cannot report success and that skipped work still counts as an attempt.
- Docs and copy must not imply a live DoorDash merchant connection.
- Skip lockfiles and anything CI already checks.
- Style and naming are a Nit. Report five of those at most.
