---
"@hypequery/clickhouse": patch
---

Fix long `IN` lists with `parameterBinding: 'server'`. Lists of about 1,000 values or more failed with "Too many form fields", because each value was its own query parameter. Lists of 100 or more values, including tuple lists, are now sent as `Array(...)` parameters, split so each fits ClickHouse's field limit, and moved to the request body when they are too long for the URL. Shorter lists and the default client-side binding are unchanged.
