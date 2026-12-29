---
"hypequery-app": minor
---

Upgrade the hypequery libraries the app runs on: `@hypequery/clickhouse` 2.16, `@hypequery/datasets` 0.38 and `@hypequery/mcp` 0.19. Datasets can use nested and total measures. SQL written in a dataset is checked more strictly, so a published model that hides a subquery or join from tenant filtering is now refused and has to be changed and published again.
