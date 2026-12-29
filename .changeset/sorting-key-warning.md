---
"@hypequery/clickhouse": minor
"@hypequery/cli": minor
---

Warn in development when a query filters a table only by columns that its sorting key, partition key and skipping indexes don't cover, so ClickHouse has to read the whole table. `hypequery generate` writes the columns to look for into `tables`; pass it to `createQueryBuilder({ ..., tables })`. Silence the warning with `.allowFullScan()` on a query, or with `allowFullScan: ['small_table']` on the builder. Schema files generated earlier keep working without the warning; regenerate them before running `hypequery generate --check`.
