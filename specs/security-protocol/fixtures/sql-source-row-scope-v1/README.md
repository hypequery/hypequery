# SQL-source row scope v1 fixtures

This family accompanies RFC 0033. It holds the cases that need an RFC 0028 SQL source (`source` as an object). They were split out of `field-sql-v1` so that an implementation without SQL sources can still announce the field-SQL rules.

Every case is a deployment contract 2 (`surface: "deployment"`):

- Field SQL may qualify a column with the SQL source's alias (rule 7).
- A SQL source on a tenant-scoped dataset (`tenant.kind: "required"`) that breaks a scoped-source rule is `HQ_DEPLOYMENT_INVALID_VALUE`. The rules are: no subqueries or CTEs, one table per branch (no function forms of `in`), no cross-row computation (block-row functions are refused quoted or not), and the tenant column passed through at the same position in every branch, with no `*` or `t.*` to move it.
- A SQL source on a dataset without tenancy keeps RFC 0028's rules unchanged.

Every case was generated with, and checked against, the TypeScript reference implementation, which announces this family. Python doesn't implement RFC 0028 SQL sources yet, and gains this family when it does.
