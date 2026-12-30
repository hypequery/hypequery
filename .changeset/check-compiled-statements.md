---
"@hypequery/cli": patch
---

`hypequery check` plans ClickHouse statements through the project's own query builder, with values sent as query parameters when `@hypequery/clickhouse` is 2.16 or later. It no longer depends on `substituteParameters`, which 3.0 removes.
