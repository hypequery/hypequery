---
"@hypequery/datasets": minor
"@hypequery/serve": minor
"@hypequery/react": minor
"@hypequery/mcp": minor
---

Deprecate standalone metrics: `Dataset.metric()`, metric handles, `metrics` in `createAPI()`, `useMetric()`, `useInfiniteMetric()` and the MCP `query_metric` tool. They keep working in 0.x and are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures`, with `measure.derived()` for formulas, and query the dataset; it sends the same SQL. A metric endpoint serves one measure and a dataset endpoint serves all of them, so check access before you switch an endpoint. Steps: https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures

Consumer-breaking: no
