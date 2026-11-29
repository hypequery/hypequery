---
"@hypequery/serve": patch
---

Metric endpoints now refuse tenant-scoped requests when the metric's dataset has no `tenantKey`, matching dataset endpoints. Previously such a request ran with no tenant filter and could return every tenant's rows. If you see the new 500 (`Metric endpoint "<name>" requires dataset tenantKey and serve tenant runtime when tenant isolation is enabled.`), set `tenantKey` on the metric's dataset.

`createAPI` also warns at startup when a registered dataset or metric's dataset has no `tenantKey`, or when Serve `tenant.column` differs from a dataset's `tenantKey`. Semantic endpoints always filter on `tenantKey`; `tenant.column` only scopes hand-written builder queries.
