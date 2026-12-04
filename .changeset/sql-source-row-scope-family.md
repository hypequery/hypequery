---
"@hypequery/protocol-conformance": minor
---

The RFC 0033 cases that need an RFC 0028 SQL source move from `field-sql-v1` into a new `sql-source-row-scope-v1` family: a SQL source's alias as a field-SQL qualifier, and the scoped-SQL-source rules. An implementation without SQL sources can now announce `field-sql-v1`, as the Python implementation does. The reference adapter announces both families. An adapter that announces `field-sql-v1` and implements SQL sources should also announce `sql-source-row-scope-v1` to keep the same coverage.
