# @hypequery/onboard-engine

hypequery's onboarding analysis for ClickHouse. It reads a ClickHouse schema
and data and reports what a semantic model needs to know:

- schema discovery and engine metadata;
- the first pass over tables and columns;
- grain checks;
- join candidates and `check_join`;
- measure checks and findings;
- query-history observations, with privacy filtering;
- column roles and semantics;
- access bounds and connection capabilities.

The engine never opens a network connection itself. Every function that
queries ClickHouse takes a query function, `(connection, sql, options) =>
Promise<string>`, and the caller decides how queries reach the server.

## Who uses it

- The hypequery CLI loads it at runtime for `hypequery schema inspect`,
  `hypequery onboard analyze` and `hypequery onboard check`. It is not a
  dependency of the CLI, so engine releases reach CLI users without a CLI
  release.
- hypequery imports it as a workspace package.

## Usage

Each module is a subpath export:

```ts
import { discoverSchema } from "@hypequery/onboard-engine/introspection";
import { verifyGrainChecks } from "@hypequery/onboard-engine/grain-check-runner";
```

The engine never opens a connection. Every runner takes the connection and a
query function (`ClickHouseQuery<C>`), and hands the connection back to that
function unchanged. It reads only where the connection points
(`ClickHouseTarget`: host, database, databases, username), so the connection
type is the caller's: one with a password, or a reference to a credential held
somewhere else.

## Development

The engine is developed in the hypequery repository
(`packages/onboard-engine`), because it changes with the product while it is
being tested. It may move to hypequery Core once it changes less often.

```sh
pnpm --filter @hypequery/onboard-engine build
pnpm --filter @hypequery/onboard-engine test
```

Tests named `*.clickhouse.test.ts` and `*.local.test.ts` run against
`clickhouse local` and are skipped unless `CLICKHOUSE_LOCAL_BINARY` names a
ClickHouse binary:

```sh
CLICKHOUSE_LOCAL_BINARY=$(which clickhouse) pnpm --filter @hypequery/onboard-engine test
```

`query-history.live.test.ts` needs a running ClickHouse server container,
named by `QUERY_HISTORY_CLICKHOUSE_CONTAINER`.

## Wording

Messages the engine returns name the caller as "hypequery", which reads
right in the app and in the CLI.

The engine reads no environment variables.

## License

Apache-2.0
