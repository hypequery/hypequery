---
"@hypequery/datasets": minor
"@hypequery/protocol": minor
---

Dimensions and measures defined with `sql` can now be queried with a relationship, when every column in the SQL is qualified with the dataset's own source, such as `orders.subtotal - orders.discount`. This includes a measure with a fixed filter on a related field. SQL with an unqualified column is still refused, and the error now names the column. `analyzeProtocolFieldSql` reports unqualified names in a new `unqualified` field.

Consumer-breaking: no
