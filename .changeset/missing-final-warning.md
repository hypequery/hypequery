---
"@hypequery/clickhouse": minor
"@hypequery/cli": minor
---

Warn in development when a query reads a `ReplacingMergeTree` without `FINAL`, which can return rows that have since been replaced. `hypequery generate` now also writes `tables`, with each table's engine; pass it to `createQueryBuilder({ ..., tables })` to turn the warning on. Add `.final()` to fix a query, or the new `.allowDuplicates()` when duplicates are fine. New projects from `hypequery init` pass it. The generated schema also notes each table's engine and sorting key in a comment, so regenerate before running `hypequery generate --check`.
