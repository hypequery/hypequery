# Row-scoped field SQL v1 fixtures

This family accompanies RFC 0033. It covers the rules for author SQL inside a dataset field (a dimension's or measure's `sql-expression`) on a dataset whose source is a table.

Each case names its `surface`:

- `sql-expression`: the value is an RFC 0005 SQL-expression envelope, validated on its own. A construct that reads outside the current row is `HQ_QUERY_IMPLEMENTATION_INVALID_VALUE`. A column the SQL reads but its `dependencies` don't declare is `HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE`.
- `deployment`: the value is a deployment contract 2 with table sources. Field SQL that qualifies a column with anything but the dataset's own source is `HQ_DEPLOYMENT_INVALID_REFERENCE`. An envelope failure inside a contract keeps its `HQ_QUERY_IMPLEMENTATION_*` code (RFC 0006).

`success.json` holds the row-level expressions real models use: arithmetic, `if`/`multiIf`/`CASE`, `IN` over literals, tuple access, date functions, lambdas, parametric aggregates, `CAST` and `::`, `EXTRACT … FROM`, `INTERVAL`, typed literals, and source-qualified columns. `rejections.json` pins one stable code per rule.

The RFC 0033 cases that need an RFC 0028 SQL source (a SQL source's alias as a qualifier, and the scoped-SQL-source rules) are in `sql-source-row-scope-v1`. They were split out so that an implementation without SQL sources can announce this family. Its validator refuses the object form of `source` with `HQ_DEPLOYMENT_TYPE`, so those cases would fail for a reason unrelated to RFC 0033.

Every case was generated with, and checked against, the TypeScript reference implementation. The TypeScript and Python implementations both announce this family.
