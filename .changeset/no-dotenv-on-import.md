---
"@hypequery/clickhouse": patch
---

Importing `@hypequery/clickhouse` no longer loads the working directory's `.env` into `process.env`. The `hypequery` and `hypequery-generate-types` commands still load it. If your own script or server relied on the import to load `.env`, load it yourself, for example with `node --env-file=.env` or `import 'dotenv/config'`.
