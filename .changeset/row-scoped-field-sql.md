---
"@hypequery/protocol": minor
"@hypequery/datasets": minor
"@hypequery/protocol-conformance": minor
---

Security fix: field SQL can no longer read rows outside a dataset's tenant scope (RFC 0033).

A dimension's or measure's `sql` is emitted inside a query whose tenant filter, enforced constraints and row policies apply to the dataset's source. A subquery or table reference in that SQL read rows those predicates exclude. Field SQL now reads only the current row of its dataset's own source. `dataset()`, `assertDeployable`, `buildProtocolDeploymentContract` and protocol deployment validation all refuse:

- `SELECT`, `WITH`, `FROM`, `JOIN`, `UNION` and other query clauses, so subqueries, CTEs and table functions are refused;
- a table after `IN` (`x IN t`, `x IN (t)`), and the function forms of `in`;
- `dictGet` and other `dict*` functions, `joinGet`, `file`, `getSetting`, `arrayJoin`, `neighbor`, `runningDifference`, `runningAccumulate` and `COLUMNS`;
- aliases (`AS` outside `CAST`, and implicit aliases), `?` placeholders, `#` comments and malformed numbers;
- column qualifiers other than the dataset's own table or SQL-source alias;
- a column the SQL reads that its `dependencies` don't declare. A lambda parameter is exempt only inside its own lambda. This check runs when dependencies are declared, and deployment requires them.

A SQL source (RFC 0028) on a dataset with a `tenantKey` must now keep every row under its own tenant. It may not use subqueries or CTEs. Each `UNION ALL` branch reads one table, with no join other than `ARRAY JOIN`. Windows, totals, row limits, `neighbor` and the other block-row functions (quoted or not), and the function forms of `in` are refused. Every branch passes the tenant column through as a plain column at the same position, and no branch may select `*` or `t.*`, whose expansion would move that position. Separately, `x IN (t)` now counts as a table reference in every SQL source.

Errors name the field and the offending token, for example `dimension "tier" sql uses SELECT.` In contracts, an envelope failure is `HQ_QUERY_IMPLEMENTATION_INVALID_VALUE` at the field's `sql` path. An undeclared column is `HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE` at `dependencies`. A foreign qualifier is `HQ_DEPLOYMENT_INVALID_REFERENCE`. A scoped SQL source failure is `HQ_DEPLOYMENT_INVALID_VALUE` at `source.sql`.

**Migration.** Models that deploy today may now be refused. Read another table through a relationship. Use a SQL-sourced dataset (one `SELECT` per table, combined with `UNION ALL`). Compare against totals with a `total` or `nested` query calculation. Move dictionary lookups into a view or a materialized column. Write `tupleElement(t, 'f')` instead of `t.f` on tuple columns. Quote a column named like a refused keyword.

New protocol exports: `analyzeProtocolFieldSql`, `protocolFieldSqlQualifiers`, the types `ProtocolFieldSqlAnalysis`, `ProtocolFieldSqlAnalysisOptions` and `ProtocolFieldSqlRefusal`, and `analyzeProtocolSqlSource`'s optional `scopedColumns` option (`ProtocolSqlSourceAnalysisOptions`). `@hypequery/protocol-conformance` adds the `field-sql-v1` fixture family.

Consumer-breaking: `ProtocolSqlSourceRefusal` gains `scoped-subquery`, `scoped-join`, `scoped-cross-row` and `scoped-projection`, so an exhaustive map over it needs four entries. `validateProtocolSqlExpression` and the deployment validators refuse field SQL and tenant-scoped SQL sources they accepted before, including stored releases on load. Migration: add messages for the new refusal reasons, and change refused models as described above.
