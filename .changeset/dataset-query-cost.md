---
"@hypequery/datasets": minor
"@hypequery/serve": minor
---

Report what dataset queries cost the database. `createDatasetClient({ queryCost: true })` adds `meta.cost` with the dataset, tenant, rows and bytes read, server time and query ids; pass a function to receive every cost. In serve, the new `onQueryCost` hook reports it for each dataset endpoint query. Cached results say `cached: true` instead of repeating the original cost. Off by default. Serve never sends the cost to callers, unless the endpoint sets `trustedDiagnostics`. The counters need `@hypequery/clickhouse` 2.17.0.

Consumer-breaking: no
