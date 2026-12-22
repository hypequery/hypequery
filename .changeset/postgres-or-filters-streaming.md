---
"@hypequery/postgres": minor
---

Caller filters with `or`, `not` and nested `and` groups now run on Postgres (the builder gains `whereGroup`, `orWhere` and `orWhereGroup`). `stream()` works on Postgres: the pg driver reads a server-side cursor in batches of `streamBatchRows` (default 10,000), with no row ceiling and one batch in memory. A new opt-in `maxPlanCost` refuses a query whose `EXPLAIN` cost estimate exceeds it, before it runs.
