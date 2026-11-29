---
"@hypequery/clickhouse": patch
---

Deprecate `TenantConfig`, `DatasetDefinition.tenant` and `QueryContext` from the dataset API. No query path reads them, so they never added a tenant filter. Declare `tenantKey` on a `@hypequery/datasets` dataset and pass `runtime: { tenant }` to `createDatasetClient({ queryBuilder })` calls instead. The types remain exported.
