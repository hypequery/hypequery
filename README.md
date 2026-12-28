<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./website-next/public/logo-on-dark.png" />
    <img src="./website-next/public/logo.png" alt="hypequery, open-source analytics layer for ClickHouse" width="300" />
  </picture>
</p>

<p align="center"><strong>Open-source analytics for ClickHouse.</strong></p>

<p align="center">A <a href="https://clickhouse.com/docs/integrations/connectors/data-visualization/community-integrations/hypequery-and-clickhouse">ClickHouse</a> community integration.</p>

<p align="center">
  <a href="https://www.npmjs.com/org/hypequery"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fhypequery.com%2Fapi%2Fnpm-downloads&amp;logo=npm" alt="Total npm downloads across hypequery packages" /></a>
  <a href="https://glama.ai/mcp/servers/hypequery/hypequery"><img src="https://glama.ai/mcp/servers/hypequery/hypequery/badges/score.svg" alt="hypequery/hypequery MCP server" /></a>
</p>

[hypequery](https://hypequery.com) is open-source analytics for ClickHouse. Define metrics and tenant access rules once, then use them across dashboards, AI chat, APIs and AI agents. Run the self-hosted app, which adds a UI, releases and embeds, or build with the TypeScript and Python (beta) SDKs in your own backend. The TypeScript SDK also includes a standalone, type-safe ClickHouse query builder.

<p align="center">
  <a href="https://hypequery.com/docs/app/quick-start">Run the app</a> ·
  <a href="https://hypequery.com/docs/quick-start">TypeScript quick start</a> ·
  <a href="https://hypequery.com/docs/python">Python quick start</a> ·
  <a href="https://hypequery.com/docs/capabilities">Capabilities</a> ·
  <a href="https://github.com/hypequery/hypequery-examples">Examples</a> ·
  <a href="https://hypequery.com/clickhouse-mcp">MCP</a>
</p>

## Run the app

The app has chat and dashboards for your team and your customers, a data model you edit in the app or in code, a REST API and an MCP server. This starts it with sample data, on your machine:

```bash
git clone --depth 1 https://github.com/hypequery/hypequery.git
cd hypequery/cloud/deploy/compose
./setup.sh --demo
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

Then open http://localhost:3000. See the [quick start](https://hypequery.com/docs/app/quick-start) and [self-hosting guide](https://hypequery.com/docs/self-hosting), or read on to build with the SDKs.

## Define a metric once

```ts
import { dataset, dimension, measure } from '@hypequery/datasets';

export const Orders = dataset('orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  timeKey: 'created_at',
  dimensions: {
    region: dimension.string(),
    status: dimension.string(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('id'),
    p95OrderValue: measure.percentile('amount', 0.95),
  },
});

export const revenue = Orders.metric('revenue', {
  measure: 'revenue',
});
```

Use the same revenue calculation in a React dashboard, an authenticated HTTP endpoint or an MCP tool for an AI agent. Pass the tenant ID from your backend so each customer sees only their own orders.

## Start in minutes (TypeScript)

```bash
npm install -D @hypequery/cli
npx hypequery init
npx hypequery dev
```

Or add only the ClickHouse query builder:

```bash
npm install @hypequery/clickhouse
```

```ts
const revenueByRegion = await db
  .table('orders')
  .select(['region'])
  .where('status', 'eq', 'completed')
  .sum('amount', 'revenue')
  .groupBy('region')
  .orderBy('revenue', 'DESC')
  .execute();
```

No hand-written result interface. No `any[]`. The result is inferred from your real schema and the query itself.

## Python (beta)

The Python SDK implements the same datasets and Serve protocol, checked against the same conformance fixtures. Serve it from FastAPI, Django, Flask, or any ASGI or WSGI server.

```bash
pip install "hypequery[clickhouse]==0.1.0b2"
```

```python
from hypequery.datasets import Dataset, DatasetQuery, ExecutionContext, create_dataset_client, dimension, measure, tenant
from hypequery.execution import ClickHouseConnection, create_clickhouse_executor

orders = Dataset(
    name="orders",
    source="orders",
    tenant_key="tenant_id",
    dimensions={"country": dimension("string")},
    measures={"revenue": measure.sum("amount")},
)

analytics = create_dataset_client(executor=create_clickhouse_executor(ClickHouseConnection.from_env()))
result = analytics.execute(
    orders,
    DatasetQuery(dimensions=("country",), measures=("revenue",)),
    context=ExecutionContext(tenant=tenant("org_123")),
)
```

See the [Python docs](https://hypequery.com/docs/python) and [`python/hypequery`](./python/hypequery).

## ClickHouse MCP server

[`@hypequery/mcp`](./packages/mcp-server) is a governed ClickHouse MCP server for Claude Code, Cursor, Codex and other agents. Agents call `list_datasets`, `get_dataset_schema`, `query_metric` and `query_dataset` against the datasets and metrics you define; there is no raw SQL tool. To try it against the public ClickHouse playground in five minutes, install the packages, save the `mcp-config.mjs` from the [Claude Code guide](https://hypequery.com/blog/clickhouse-mcp-claude-code), and add the server to your agent:

```bash
npm install @hypequery/mcp @hypequery/datasets @hypequery/clickhouse
claude mcp add clickhouse -- npx -y @hypequery/mcp --config "$PWD/mcp-config.mjs"
```

Setup for Claude Desktop, Cursor and Codex, and how it compares with ClickHouse's own MCP servers, is on [hypequery.com/clickhouse-mcp](https://hypequery.com/clickhouse-mcp).

## What the analytics layer handles

- **ClickHouse-native:** generated types plus `FINAL`, `LIMIT BY`, percentiles, `argMax`, arrays, CTEs, streaming, and window expressions.
- **Governed in code:** dimensions, measures, metrics, relationships, and time grains live beside your application.
- **Multi-tenant by design:** runtime tenant scope fails closed instead of relying on every query author to remember a filter.
- **Frontend ready:** typed TanStack Query hooks for named queries, metrics, and datasets.
- **Agent ready:** MCP tools expose approved analytics, not unrestricted SQL.
- **Two languages, one contract:** TypeScript and Python produce the same semantic and deployment artifacts.
- **Easy to adopt:** start with one local query and add the semantic, HTTP, React, or MCP layers only when needed.

## Packages

| Package | Job |
| --- | --- |
| [`@hypequery/clickhouse`](./packages/clickhouse) | Type-safe ClickHouse query builder |
| [`@hypequery/datasets`](./packages/datasets) | TypeScript semantic layer |
| [`@hypequery/serve`](./packages/serve) | Validated analytics APIs and OpenAPI |
| [`@hypequery/react`](./packages/react) | Typed React hooks |
| [`@hypequery/mcp`](./packages/mcp-server) | Governed ClickHouse MCP server |
| [`@hypequery/cli`](./packages/cli) | Setup, generation, local docs, and deployment |
| [`hypequery`](./python/hypequery) (PyPI) | Python datasets, execution, Serve, and CLI (beta) |

## Explore

- [What hypequery supports today](https://hypequery.com/docs/capabilities)
- [ClickHouse semantic layer](https://hypequery.com/clickhouse-semantic-layer)
- [Multi-tenant analytics](https://hypequery.com/docs/datasets/multi-tenancy)
- [React hooks](https://hypequery.com/docs/react/getting-started)
- [MooseStack EOL comparison](https://hypequery.com/compare/hypequery-vs-moose)
- [MooseStack migration guide](https://hypequery.com/blog/migrating-moosestack-to-hypequery)

If hypequery saves you from another copied SQL string or drifting metric, a GitHub star helps the next team find it.

## Project resources

[Contributing](./.github/CONTRIBUTING.md) · [Security policy](./.github/SECURITY.md) · [Package changelogs](./docs/CHANGELOG.md)

## License

Apache-2.0. See [LICENSE](./LICENSE).
