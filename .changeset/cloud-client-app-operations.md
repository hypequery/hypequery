---
"@hypequery/cloud-client": minor
"@hypequery/cli": minor
---

Match the operations of the app in `cloud/`. New: `customerContext.get` and `customerContext.set`, every MCP URL in `projects.connectInfo`, a finer `state` on listed drafts, and the `PLAN_PROJECT_LIMIT`, `PLAN_SEAT_LIMIT` and `PLAN_FEATURE_REQUIRED` errors. `drafts.open` and `drafts.save` now say why ClickHouse failed instead of returning `INTERNAL`.
