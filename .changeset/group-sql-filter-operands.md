---
"@hypequery/datasets": patch
---

**Security:** group field SQL before comparing it in a filter. On Postgres, filtering on a dimension whose `sql` has a top-level `OR` let that `OR` escape the tenant filter, so the query could return other tenants' rows. Upgrade if you use `@hypequery/postgres` with such a dimension and a `tenantKey`. ClickHouse query filters already grouped an `OR`. Measure filters on such a dimension could count the wrong rows on both engines, and no longer do.
