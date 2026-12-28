# hypequery

Customer-facing analytics on ClickHouse: a data model your team publishes,
and an API, an MCP server, chat and embeds for your customers, each scoped
to their own rows. Open source, and self-hostable on one machine.

```bash
cd deploy/compose
./setup.sh --demo
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Then open http://localhost:3000. The guide is in
[`docs/self-hosting`](./docs/self-hosting/README.md).

Everything outside the `ee/` directories is Apache-2.0 ([`LICENSE`](./LICENSE)).
`ee/` and `apps/web/src/ee/` are under a commercial licence
([`ee/LICENSE`](./ee/LICENSE)).

This directory is a pnpm workspace of its own, apart from the
[hypequery SDKs](../README.md) in the rest of the repository. Data models are
written with those and deployed here with the hypequery CLI, or drafted in
the app with the assistant.

## What is in here

| Path | What it is |
| --- | --- |
| `apps/web` | The app and every project's endpoints (REST, MCP, embeds), in Next.js. Applies migrations and runs scheduled jobs when it starts |
| `apps/executor` | Runs queries against ClickHouse. The only service that can open a saved ClickHouse credential |
| `packages/execution-contract` | What web and the executor share: request shapes, credential sealing, the network policy |
| `packages/embed` | `@hypequery/embed`, the SDK that puts chat and dashboards in a customer's page |
| `packages/onboard-engine` | Reads a ClickHouse schema and proposes a data model |
| `deploy/compose` | The self-hosted stack: Postgres, web, executor, optionally Caddy |
| `docs/self-hosting` | The operator's guide |
| `docs` | How the app works: [the index](./docs/README.md) |
| `examples/embed-next` | A Next.js app with the chat and dashboards embedded in a page |
| `evaluation/analysis` | Checks the app's answers to analytical questions against hand-written SQL |
| `ee/`, `apps/web/src/ee` | Hosted-only and paid features, under `ee/LICENSE` |

## Develop

You need Node 22, pnpm 9 (`corepack enable`) and a Postgres you can throw
away. From this directory:

```bash
pnpm install
pnpm build
cp apps/web/.env.example apps/web/.env
cp apps/executor/.env.example apps/executor/.env
pnpm --filter @hypequery-app/web db:migrate
pnpm dev:stack   # the app on :3000 and the executor on :8080
```

The example env files are for local development, and say which values must
change for production. CSV uploads need a local ClickHouse and object store:
[`docs/csv-uploads-local-dev.md`](./docs/csv-uploads-local-dev.md).

Before a pull request:

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
```

A change someone running the app would notice needs a changeset
([`.changeset/README.md`](./.changeset/README.md)). Also:

- Tests come with the change, and a bug fix starts with a failing one.
- A database change is a migration in `apps/web/drizzle`, made with
  `pnpm --filter @hypequery-app/web db:generate`.
- Never log or return a secret, a credential or a customer's query text.
- Code outside `ee/` imports from it only where
  `scripts/ee-boundary-baseline.json` lists, behind an entitlement check.
- `pnpm lint` refuses a production dependency whose licence isn't on the list in
  `scripts/check-dependency-licenses.mjs`.

Report a vulnerability by email, not in an issue: see the
[security policy](../.github/SECURITY.md).

## Health checks

- `GET /api/healthz`: the process is up. No dependencies.
- `GET /api/readyz`: the configuration is valid and Postgres answers within
  three seconds; `503` until then. It never reports a setting's value or an
  exception's message.
