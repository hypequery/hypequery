# @hypequery/postgres

## 0.1.1

### Patch Changes

- 1918a64: Cap the `@hypequery/datasets` peer at `<1.0.0`, so installs of this release never resolve a datasets 1.0 whose query builder contract may differ.

## 0.1.0

### Minor Changes

- b661649: Query calculations run on Postgres: `limitBy` (as a `row_number()` filter), the `other` bucket, share and total of non-additive measures, and nested calculations. So do nested and total measures (`measure.nested`, `measure.total`), whose `avg` reduction is floating point as on ClickHouse. Results match ClickHouse in the cross-engine parity suite.
- 12b73c5: New package: run hypequery datasets on Postgres. Pass `createPostgresQueryBuilder({ pool })` to `createDatasetClient({ queryBuilder })`. The full datasets surface is supported:
  
  - aggregates, including percentile, argMax/argMin, stddev and variance
  - measure filters, segments, caller filters and time grains in a query timezone
  - derived measures, `having` and relationship traversal
  - time measures (trailing, toDate, cumulative, shift) and formulas over them
  
  Results match ClickHouse, checked by a cross-engine parity suite over identical data. Division is floating point, `round` rounds half to even, NULLs sort last, weeks start on Sunday, and buckets stay distinct across DST transitions. Each query runs read-only with a statement timeout, through a server-side cursor that admits only a single query and refuses results over `maxRows` (default 100,000), and is cancelled on abort. Set `searchPath` to pin name resolution for every query, with `pg_catalog` first and `pg_temp` last. Nothing outlives a query's transaction, so transaction-mode poolers such as PgBouncer work. Raw `sql` fields are checked by a Postgres-aware lexer, held to Postgres's own scanner by a generated corpus; it refuses `$` outside quoted literals and `E'…'` forms whose meaning varies by Postgres version.
  
  Requires `@hypequery/datasets` 0.38.0 or later for the engine-neutral SQL dialect and time filters.
- c263b2a: Caller filters with `or`, `not` and nested `and` groups now run on Postgres (the builder gains `whereGroup`, `orWhere` and `orWhereGroup`). `stream()` works on Postgres: the pg driver reads a server-side cursor in batches of `streamBatchRows` (default 10,000), with no row ceiling and one batch in memory. A new opt-in `maxPlanCost` refuses a query whose `EXPLAIN` cost estimate exceeds it, before it runs.
