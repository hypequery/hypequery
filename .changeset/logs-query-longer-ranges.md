---
"@hypequery/cloud-client": minor
"@hypequery/cli": minor
---

`logs.query` takes `30d`, `90d` and `365d` as `range`, for organisations that keep request logs for longer than seven days. A range longer than what is kept returns all of it. An app older than this release refuses the new ranges.
