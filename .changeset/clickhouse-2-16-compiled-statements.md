---
"@hypequery/clickhouse": minor
---

Add compiled statements and opt-in server-side parameter binding. This is the 2.16 bridge toward 3.0: nothing is removed and no default changes.

- `parameterBinding: 'server'` sends every query value as a typed ClickHouse query parameter (`{hq_p0:UInt8}` + `query_params`) instead of rendering it into the SQL text. It applies to builder queries, streams, `rawQuery()` and dataset queries. Each value gets the type ClickHouse gives the literal hypequery rendered before, so results are unchanged. The default stays `'client'`.
- `builder.compile()` returns a `CompiledStatement` (SQL with typed placeholders, parameters, settings). The `compiled` template tag and `param(type, value)` build one from raw SQL. Run either with `db.query()`, `db.stream()`, `db.streamArrow()` or `db.command()` (new, for DDL and other statements with no rows).
- The compiled methods throw `HypequeryError` with a stable `code` and the driver error as `cause`.
- `DatabaseAdapter` gains optional `queryCompiled`, `streamCompiled`, `streamArrowCompiled` and `command` capabilities. The positional contract is unchanged, and `toCompiledStatement()` converts positional calls for adapters that bind natively.
- `settingsPolicy: { mode: 'warn' | 'enforce', allow }` checks query settings against `DEFAULT_ALLOWED_SETTINGS`. Off by default.
- Fix `{name:Map(...)}` placeholders in raw CTEs (and compiled statements run on positional-only adapters): ClickHouse cannot CAST a String to a Map, so a top-level Map is now read through a one-element `Array(Map(...))`.
- Add `havingRaw()`, `quoteIdentifier()`, `isPlainIdentifier()` and `isPlainIdentifierPath()`.

Deprecated (still working; expected removal in 3.0): `rawQuery`/`rawStream`/`rawArrowStream`, `toSQLWithParams()`, positional `having(condition, params)`, `QueryBuilder.raw()` (use `havingRaw()`), `substituteParameters()`, `escapeValue()`, `ClickHouseConnection` and browser use with `@clickhouse/client-web`, the `logger` singleton, `generateTypes` / `@hypequery/clickhouse/cli` / the `hypequery-generate-types` bin (use `@hypequery/cli`), which now prints a deprecation notice on stderr, and the legacy dataset exports on the package root (use `@hypequery/datasets`).
