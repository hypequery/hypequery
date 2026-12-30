---
"@hypequery/clickhouse": minor
---

Add `onStatistics` to `execute()`, `db.query()` and `db.rawQuery()` options. It receives the rows and bytes ClickHouse read, the server's execution time and the query id. Rows are unchanged. ClickHouse finishes the query before it sends the first row when it is set, because its totals are only exact then. Adapters without statistics keep working and never call it. `execute()` also takes `onCached`, which is called when the rows came from the cache and no query ran.
