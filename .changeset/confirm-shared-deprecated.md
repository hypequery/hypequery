---
"@hypequery/cloud-client": patch
"@hypequery/cli": patch
---

Deprecate `customerScope.confirmShared` and `hypequery customer-scope confirm-shared`. The app no longer records a dataset as shared with every customer, so it refuses the call with `NOTHING_TO_CONFIRM`, and `customerScope.list` always returns `shared: false`. Set a tenant key to scope a dataset to each customer.
