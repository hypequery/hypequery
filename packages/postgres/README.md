# @hypequery/postgres

Run [hypequery datasets](https://hypequery.com) on Postgres. Define datasets once, query them on Postgres today, and move to ClickHouse later without changing consumer code.

```ts
import pg from 'pg';
import { createDatasetClient } from '@hypequery/datasets';
import { createPostgresQueryBuilder } from '@hypequery/postgres';

const queryBuilder = createPostgresQueryBuilder({
  pool: new pg.Pool({ connectionString: process.env.DATABASE_URL }),
  statementTimeoutMs: 10_000, // default 30s; protects OLTP primaries
  searchPath: ['analytics'],  // optional: pin search_path (pg_catalog first, pg_temp last)
});

const client = createDatasetClient({ queryBuilder });
```

`pg` is not a dependency: pass any node-postgres `Pool`, or implement the one-method `PostgresDriver` interface over another client.

## What runs on Postgres

| Feature | Status |
|---|---|
| Aggregates: sum, count, countDistinct, avg, min, max | ✅ |
| percentile, argMax / argMin, stddev, variance | ✅ (exact) |
| approxCountDistinct | ✅ (exact count) |
| Measure filters, segments, tenancy | ✅ |
| Caller filters, including `or` / `not` / nested `and` groups | ✅ |
| Time grains in a query timezone (Sunday weeks, as on ClickHouse) | ✅ |
| Derived measures, `having`, metrics | ✅ |
| Relationships (single-match `LEFT JOIN LATERAL … LIMIT 1`) | ✅ |
| Raw `sql` dimensions/measures | ✅ checked by a Postgres-aware lexer; no `$` (dollar quotes, parameters) outside quoted literals |
| Time measures: trailing, toDate, cumulative, shift, and formulas over them | ✅ |
| Nested and total measures; query calculations including `limitBy`, `other` and nested | ✅ |
| `stream()` (server-side cursor, `streamBatchRows`) | ✅ |
| `streamArrow()`, funnels, retention | ❌ ClickHouse-only |
| `final: true` datasets, `measure.merge`, SQL sources (`source: { sql }`) | ❌ ClickHouse-only, refused at setup |

Every case in the datasets golden corpus, plus DST, sub-second and guard edge cases, is executed on both ClickHouse and Postgres over the same rows and must return the same results (`src/tests/integration/cross-engine-parity.test.ts`).

## Safety

With `pool`, the built-in driver runs every query in its own `READ ONLY` transaction, with `statement_timeout`, a UTC session time zone and `standard_conforming_strings` pinned. Statements use the extended protocol, which rejects more than one statement. Aborting a query's `AbortSignal` cancels it on the server (not through a transaction-mode pooler, which hides the backend's process id: there the statement runs until `statement_timeout`). `maxPlanCost` optionally refuses a query whose `EXPLAIN` estimate is above it, before it runs. A custom `PostgresDriver` receives the SQL directly and must supply these protections, and a row ceiling, itself.

Time measures validate their axis inside SQL (result limits, per-row fan-out, skipped local calendar days). Postgres has no expression that raises, so those checks fail as a cast error carrying the message; `createPgDriver` rethrows it as the plain message. A custom `PostgresDriver` should pass errors through `toGuardError` to do the same.

## Results

Results follow the hypequery value contract shared with ClickHouse:

| Postgres type | Result | Note |
|---|---|---|
| `bigint` | string | never rounded, like ClickHouse's quoted 64-bit integers |
| `integer`, `smallint`, `real`, `double precision` | number | |
| `numeric` (including `SUM`/`AVG` results) | number or string | magnitudes above `Number.MAX_SAFE_INTEGER` stay strings. Smaller decimals can lose precision when converted to numbers |
| `boolean` | boolean | |
| `timestamptz` | `YYYY-MM-DD HH:MM:SS[.fff]` in UTC | the session runs in UTC |
| `timestamp`, `date` | their wall-clock text | |
| `uuid`, text types, `interval`, others | text | |
| `json`, `jsonb` | parsed | |
| one-dimensional `boolean[]`, `smallint[]`, `integer[]`, `bigint[]`, `real[]`, `double precision[]`, `numeric[]`, `text[]`, `varchar[]`, `uuid[]`, `timestamptz[]`, `timestamp[]`, `date[]` | arrays, each element as above | other arrays (`json[]`, `jsonb[]`, `char[]`, `interval[]`, …) and multi-dimensional arrays stay text |

Dataset measures are serialized as strings, as on ClickHouse. Time buckets render as `YYYY-MM-DD HH:MM:SS` (minute, hour, day) or `YYYY-MM-DD` (week and coarser).
