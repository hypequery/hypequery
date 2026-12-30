---
"@hypequery/clickhouse": major
---

Turn on the 2.x safety options by default, and drop browser support.

| Option | 2.x default | 3.0 default | To keep the 2.x behaviour |
| --- | --- | --- | --- |
| `parameterBinding` | `'client'` | `'server'` | `parameterBinding: 'client'` |
| `settingsPolicy` | off | rejects settings outside the allowlist | `settingsPolicy: { mode: 'off' }` |
| `identifierPolicy` | off | rejects invalid table, column and alias names | `identifierPolicy: { mode: 'off' }` |

Both policies accept `mode: 'off'`, and `mode` is optional: `settingsPolicy: { allow: ['my_setting'] }` adds to the enforced list. `join_default_strictness`, `optimize_use_projections` and the async insert tuning settings are now on the default list.

`@clickhouse/client-web` is no longer supported: `config.client` takes a client from `@clickhouse/client`. `@clickhouse/client-common` is no longer a dependency, and `ClickHouseSettings` is the type from `@clickhouse/client`.

A builder you wrap for `createDatasetClient` should spread the original, `{ ...db, table: ... }`. SQL expressions in dataset definitions then pass the identifier check through your `table()` too.
