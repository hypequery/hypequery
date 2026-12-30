---
"@hypequery/datasets": major
"@hypequery/serve": minor
"@hypequery/react": minor
"@hypequery/mcp": minor
---

Remove standalone metrics, deprecated in 0.x. A dataset's `measures` answer the same queries, with `measure.derived()` for formulas. `npx hypequery upgrade` lists every use in your project.

- `@hypequery/datasets`: `Dataset.metric()`, metric handles and their types, `{ metrics }` in `publishDatasets().publish()`, `buildMetricInputSchema()`, `buildMetricQuerySignature()`, and the aggregation helpers that only described metrics (`sum()`, `count()`, `avg()` and the rest; `measure.sum()` and so on are unchanged). `SEMANTIC_CONTRACT_VERSION` is 4: a semantic contract no longer has a `metrics` key.
- `@hypequery/serve`: `metrics` and `semanticPaths.metrics` in `createAPI()`, and the `/metrics/<name>` endpoints.
- `@hypequery/react`: `useMetric()` and `useInfiniteMetric()`. A client generated from an older server's contract still builds; call its metric endpoints with `useQuery()`.
- `@hypequery/mcp`: the `query_metric` tool. `list_datasets` no longer returns `metricCount`.

Consumer-breaking: `Dataset.metric()`, `MetricRef`, `MetricQuery`, `MetricHandle`, the published metric types, `buildMetricInputSchema()` and `buildMetricQuerySignature()` are removed, and a semantic contract no longer has `metrics`. Migration: declare the calculation in the dataset's `measures` and run `analytics.execute(Dataset, { ...query, measures: ['name'] })`. Steps: https://hypequery.com/docs/datasets/metrics
