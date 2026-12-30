---
"@hypequery/clickhouse": major
---

Remove the APIs deprecated in 2.x. Every replacement already works in 2.18, and `npx hypequery upgrade` lists the uses left in a project.

| Removed | Use instead |
| --- | --- |
| `rawQuery()`, `rawStream()`, `rawArrowStream()` | `` db.query(compiled`...`) ``, `db.stream(...)`, `db.streamArrow(...)`, `db.command(...)` |
| `toSQLWithParams()` | `compile()` |
| `getConfig()` | `getQueryNode()` |
| `having(condition, params)` | `havingRaw()`, or an outer `db.from(...)` query |
| `QueryBuilder.raw()` | `havingRaw()` |
| the `host` connection option | `url` |
| `ClickHouseConnection` | `createQueryBuilder()` |
| `logger` | `onQuery` on `createQueryBuilder()` |
| `generateTypes`, `@hypequery/clickhouse/cli`, `hypequery-generate-types` | `npx hypequery generate` |
| the dataset API on the package root (`sql`, `dimension`, `metric`, …) | `@hypequery/datasets` |

Completed queries are no longer printed to the console. `substituteParameters()` and `escapeValue()` stay exported and deprecated, because current chDB releases import them.
