---
"@hypequery/cli": minor
---

Add `hypequery upgrade`. It lists every use of a hypequery API that `@hypequery/clickhouse` 3.0 or `@hypequery/datasets` 1.0 removes, with the file, line and replacement. `--write` rewrites the ones that cannot change meaning (`host` to `url`, `QueryBuilder.raw()` to `havingRaw()`), and `--check` exits 1 while any are left, or when a hypequery package it needs isn't installed, for CI. It reads your code with your project's TypeScript and runs none of it.
