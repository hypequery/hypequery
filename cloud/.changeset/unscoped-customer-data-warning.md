---
"hypequery-app": minor
---

Review & publish warns when a dataset holds customers' rows but isn't scoped to each customer, so any API key could read all of them. It names the dataset and column, says how to scope it, and repeats the warning in the confirmation. Publishing still works, and datasets confirmed as shared aren't listed.
