---
"@hypequery/datasets": minor
"@hypequery/serve": minor
"@hypequery/react": minor
"@hypequery/mcp": minor
---

Deprecate standalone metrics: `Dataset.metric()`, metric handles, `metrics` in `createAPI()`, `useMetric()`, `useInfiniteMetric()` and the MCP `query_metric` tool. They keep working in 0.x and are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures`, with `measure.derived()` for formulas, and query the dataset; under the same name, it sends the same SQL. Derived measures need a client built with `queryBuilder`, so move off `backend` first. The aggregation helpers that only described metrics (`sum()`, `count()`, `avg()` and the rest, exported from `@hypequery/datasets`) are deprecated too; use `measure.sum()` and so on. A metric endpoint serves one measure and a dataset endpoint serves all of them, so check access before you switch an endpoint. Steps: https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures

Consumer-breaking: no
