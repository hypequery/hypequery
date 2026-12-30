---
"@hypequery/clickhouse": major
---

Remove the `@hypequery/clickhouse/datasets` entry point (`createBackend()`, `CreateBackendConfig`) and the optional peer dependency on `@hypequery/datasets`. Pass the query builder to the dataset client instead: `createDatasetClient({ queryBuilder: createQueryBuilder(connection) })`.
