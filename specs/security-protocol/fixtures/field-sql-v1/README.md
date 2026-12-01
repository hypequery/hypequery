# Row-scoped field SQL v1 fixtures

This family accompanies RFC 0033. It covers the rules for author SQL inside a dataset field (a dimension's or measure's `sql-expression`), and for SQL sources on tenant-scoped datasets.

Each case names its `surface`:

- `sql-expression`: the value is an RFC 0005 SQL-expression envelope, validated on its own. A construct that reads outside the current row is `HQ_QUERY_IMPLEMENTATION_INVALID_VALUE`. A column the SQL reads but its `dependencies` don't declare is `HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE`.
- `deployment`: the value is a deployment contract 2. Field SQL that qualifies a column with anything but the dataset's own source is `HQ_DEPLOYMENT_INVALID_REFERENCE`. A tenant-scoped SQL source that breaks a scoped-source rule is `HQ_DEPLOYMENT_INVALID_VALUE`. An envelope failure inside a contract keeps its `HQ_QUERY_IMPLEMENTATION_*` code (RFC 0006).

`success.json` holds the row-level expressions real models use: arithmetic, `if`/`multiIf`/`CASE`, `IN` over literals, tuple access, date functions, lambdas, parametric aggregates, `CAST` and `::`, `EXTRACT … FROM`, `INTERVAL`, typed literals, and source-qualified columns. `rejections.json` pins one stable code per rule.

Every case was generated with, and checked against, the TypeScript reference implementation. The Python implementation doesn't announce this family yet.
