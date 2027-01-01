---
"@hypequery/clickhouse": minor
"@hypequery/datasets": minor
"@hypequery/serve": patch
---

Prepare datasets for `@hypequery/clickhouse` 3.0, which removes `rawQuery()`, `rawStream()`, `rawArrowStream()` and `toSQLWithParams()`. A query builder factory can now offer `datasetStatements` to run the SQL the datasets planner writes, and `createQueryBuilder()` does. Datasets still uses the `raw*` methods while the factory has them, so nothing changes on 2.x.

Consumer-breaking: no
