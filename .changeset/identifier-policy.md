---
"@hypequery/clickhouse": minor
"@hypequery/datasets": patch
"@hypequery/serve": patch
---

Add `identifierPolicy` to `createQueryBuilder()`: `warn` reports, and `enforce` rejects, any table, column or alias name passed to a builder method that is not a valid identifier. It is off by default in 2.x, and 3.0 will reject such names. SQL expressions in dataset definitions are not affected.

Add `toRedactedSQL()` and `redactStatement()`, which show a query with each bound value replaced by its type, for logs.

Consumer-breaking: no
