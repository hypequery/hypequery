# RFC 0033: Row-scoped field SQL

- Status: Accepted
- Accepted: 2026-12-01
- Version: none (a security amendment that narrows what validators accept)
- Amends: RFC 0005 (trusted SQL expressions), RFC 0006 (deployment contract),
  RFC 0028 (SQL-sourced datasets)

## Summary

A dimension's or measure's `sql` reads only the current row of its dataset's
own source. Validators refuse field SQL that could read anything else:
subqueries, joins, table references, lookups into other objects, other rows of
the block, and other tables' qualifiers. Every column the SQL reads must be a
declared dependency.

A SQL source (RFC 0028) on a tenant-scoped dataset must keep each row under its
own tenant. It may not use subqueries or CTEs, each `UNION` branch reads one
table, nothing computes across rows, and every branch passes the tenant column
straight through at the same position.

## Motivation

The runtime applies the tenant predicate, RFC 0019 enforced constraints and
row policies as predicates on the dataset's source. Field SQL is emitted
verbatim inside that query, so anything in it that reads another relation is
outside those predicates. A subquery in a dimension's SQL could read every
tenant's rows and return them on one tenant's query. A SQL source is wrapped
the same way, so a subquery in its projection, a join, or a branch that labels
rows with a constant tenant has the same effect.

RFC 0005 and RFC 0006 treated field SQL as trusted author text. The trust is
still the author's, but the deployment boundary is the tenant scope. Someone
who can deploy a model must not be able to widen it. RFC 0028 already said
reviewers had to check the tenant column in every branch. This RFC makes the
checker enforce that instead.

## Field SQL rules

These rules apply to every SQL-expression envelope (RFC 0005) a deployment
contract carries: dimension `source` and measure `sql`. Derived, window and
shift measures carry no SQL. Their formulas are RFC 0003 expressions over
measures. `field`, `argField` and filter fields are identifiers, not SQL.

The checker lexes with RFC 0028's literal rules, using the same lexer, and
refuses:

1. **Lexical escapes.** An unterminated literal, `;`, comments (`--`, `#`,
   `/*`), `?` anywhere (the TypeScript client binds positional placeholders
   across the whole statement, so a `?` would shift which value binds the tenant
   predicate), `{`, `}` and `$` outside literals, a number immediately
   followed by a word character (`1FROM`), and any non-ASCII character outside
   a literal.
2. **Query keywords.** `SELECT`, `WITH`, `FROM`, `JOIN`, `UNION`, `EXCEPT`,
   `INTERSECT`, `WHERE`, `PREWHERE`, `HAVING`, `GROUP`, `LIMIT`, `OFFSET`,
   `QUALIFY`, `WINDOW`, `FINAL`, `SAMPLE`, `SETTINGS`, `FORMAT`, `INTO`,
   `OUTFILE`, `EXPLAIN`, `DESCRIBE` and `SHOW`, as bare words outside literals.
   The exceptions: `FROM` directly inside `EXTRACT`, `SUBSTRING`, `SUBSTR`,
   `TRIM` and `OVERLAY`, and `format(` as a function call. To use a column with
   one of these names, quote it. Refusing `SELECT` and `FROM` refuses every
   subquery, CTE and ClickHouse's FROM-first form. Table functions only appear
   after `FROM`, `JOIN` or `IN`, so refusing those refuses table functions.
3. **Tables after IN.** The right side of `IN` (with `NOT` or `GLOBAL`) is a
   parenthesized list that doesn't start with a name. ClickHouse reads a name
   there as a table, with or without parentheses: `x IN t`, `x IN (t)` and
   `x IN ((db.t))`. Lists of literals (`IN ('a', 'b')`, `IN (1, 2)`,
   `IN (NULL)`) are accepted. `position(a IN b)` is refused; write
   `position(b, a)`.
4. **Functions that leave the row.** These are refused when called, matched
   case-insensitively and whether the name is quoted or not:
   - names starting with `dict`;
   - `joinGet`, `joinGetOrNull`, `file`, `getSetting`, `getSettingOrDefault`,
     `getServerSetting`, `getMacro`, `hasColumnInTable`, `catboostEvaluate`,
     `sleep` and `sleepEachRow` (as in RFC 0028 rule 7);
   - the function forms of IN (`in`, `notIn`, `globalIn`, `globalNotIn`,
     `nullIn`, `notNullIn`, `globalNullIn`, `globalNotNullIn`);
   - `neighbor`, `runningAccumulate`, `runningDifference` and
     `runningDifferenceStartingWithFirstValue`, which read other rows of the
     block (in a `WHERE`, rows no predicate has removed yet);
   - `arrayJoin`, which multiplies the rows predicates were applied to; and
   - `COLUMNS`, which reads columns by pattern.

   A qualified function name (`db.f(`) is refused.
5. **Aliases.** `AS` outside `CAST(… AS Type)`, and an implicit alias (a name
   directly after an operand, such as `'x' tenant_id`). ClickHouse aliases are
   query-wide and resolve before columns of the same name.
6. **Undeclared columns.** Every column reference must match a declared
   dependency, either its whole text or its last segment. A column reference is
   a name, or a dot-separated chain of names, that isn't a function name, a
   lambda parameter (`x` in `x -> …` and `(x, y) -> …`), a type (after
   `CAST`'s `AS` or `::`), an expression keyword, or a typed-literal prefix
   (`DATE '…'`). A chain's last name is the column and the rest is its
   qualifier. `t.*` is refused. Expression keywords are `AND`, `OR`, `NOT`,
   `IS`, `NULL`, `TRUE`, `FALSE`, `CASE`/`WHEN`/`THEN`/`ELSE`/`END`, `LIKE`,
   `ILIKE`, `BETWEEN`, `IN`, `GLOBAL`, `DISTINCT`, `INTERVAL` and its units,
   window-frame words, and `TRIM`'s `BOTH`/`LEADING`/`TRAILING`. A column named
   like one of these is read without a check unless it is quoted.
7. **Foreign qualifiers** (contract level). A qualifier must name the dataset's
   own source: `db.t` or `t` for a table source `db.t`, or the alias of a SQL
   source. A relationship alias is never a valid qualifier. Tuple access on a
   lambda parameter (`t.1`, `t.name`) isn't a qualifier.

Rules 1 to 6 belong to the SQL-expression envelope. A failure is
`HQ_QUERY_IMPLEMENTATION_INVALID_VALUE` at `$.sql`, except rule 6, which is
`HQ_QUERY_IMPLEMENTATION_INVALID_REFERENCE` at `$.dependencies`. Inside a
contract the envelope keeps these codes, at the field's path (RFC 0006).
Rule 7 needs the dataset, so the contract validator reports it as
`HQ_DEPLOYMENT_INVALID_REFERENCE` at the field's `…source.sql` or `…sql.sql`.
The checks run after the envelope's existing structural checks.

The reverse direction stays as before: the contract validator doesn't refuse a
declared dependency the SQL never reads. Code-first `dataset()` already
refuses that.

## Field SQL beside a join

Added 2027-01-01. Until then, field SQL was refused at query time whenever a
relationship join was in scope.

Field SQL is emitted verbatim, so beside a join an unqualified name could read a
joined table's column. A planner must refuse that at query time. It may accept
field SQL of the queried dataset when both of these hold:

1. Every name the SQL reads is qualified with the dataset's own source (rule 7).
   A keyword counts as an unqualified name wherever a column could stand, because
   ClickHouse reads `sum(end)` and `hour * 2` as columns. Only keywords in a
   syntactic position, such as `CASE WHEN … END` or `INTERVAL 1 DAY`, are exempt.
2. No joined relationship's alias matches a segment of a qualifier the SQL uses,
   compared without case.

Such SQL reads only the base row, which the tenant predicate, enforced
constraints and row policies apply to, as the planner's own references do. The
join condition carries the target's row scope as before. Field SQL of a
relationship's target stays refused, because its source isn't in scope under its
own name. An implementation may keep refusing all field SQL beside a join, as
Python does.

## Scoped SQL sources

When a dataset with a SQL source has `tenant.kind: "required"`, its SQL is
checked again with the tenant field as a **scoped column**. A consumer that
applies other row predicates by column, such as RFC 0020 row policies, passes
those columns as scoped columns as well. The SQL is split into branches at
top-level `UNION`, `EXCEPT` and `INTERSECT`. In each branch:

1. **No subqueries.** `SELECT` appears only as the branch's first word. `WITH`
   (a CTE or a scalar alias), `FROM (` and a nested `FROM` are refused.
2. **One table.** `JOIN` other than `ARRAY JOIN`, a comma in the `FROM` list,
   and `IN t` / `IN (t)` are refused.
3. **No cross-row computation.** `OVER`, `WINDOW`, `QUALIFY`, `TOTALS`,
   `ROLLUP`, `CUBE`, `GROUPING`, `WITH FILL`, `LIMIT`, `OFFSET`, `FETCH`,
   `TOP`, `DISTINCT ON`, and the block-row functions above are refused. A row
   limit is refused because it keeps or drops one tenant's rows depending on
   other tenants' rows. `GROUP BY` is allowed. The tenant column passes through
   unaggregated, so ClickHouse requires it in the grouping key.
4. **Pass-through.** In the first branch, exactly one projection item is named
   after each scoped column, and it is a plain column reference: `tenant_id`,
   `e.tenant_id`, or `org_id AS tenant_id`. In every later branch, the item at
   the same position is a plain column reference named after the scoped column.
   `UNION` matches columns by position, so a later branch can't put a literal
   there. No other name in the branch may be defined with `AS`, or implicitly,
   as the scoped column or as the column the pass-through reads. `APPLY` and
   `COLUMNS` are refused, so column transformers can't rewrite it.

A failure is `HQ_DEPLOYMENT_INVALID_VALUE` at `…source.sql`. Datasets without
tenancy keep RFC 0028's rules unchanged.

Separately, RFC 0028's table-reference rule now also reads `x IN (t)`, with a
name chain alone in parentheses, as a table reference. So coverage and the
system-database rule apply to it.

## Compatibility and versioning

This RFC narrows what validators accept without a new contract or extension
version. A new version would leave the old one accepted, which is the problem.
Canonical bytes and identities of accepted contracts don't change. A contract
or code-first dataset that relied on a refused construct fails validation and
must be changed:

- Read another table's rows through a relationship.
- Use a SQL-sourced dataset. If tenant-scoped, write one `SELECT` per table
  joined with `UNION ALL`.
- Compare against a total with a query calculation (RFC 0026 `total`, RFC 0032
  `nested`).
- Move lookups such as `dictGet` into a view or materialized column that the
  database operator owns.
- Write `tupleElement(t, 'f')` instead of `t.f` on a tuple column, and
  `has(['a', 'b'], x)` instead of `x IN arr`.

Consumers must refuse stored releases that fail these rules on load, as they
refuse any invalid contract. Code-first `dataset()` applies the same rules
when a dataset is defined. Self-hosted applications keep raw SQL through the
query builder and named queries, outside any dataset's tenant scope.

## Security notes

- The checker is lexical and errs towards refusal. Every word and function it
  refuses is listed above, so implementations agree.
- Keyword-named columns used bare (rule 6) and keyword-named implicit aliases
  are not checked. Neither can name another relation. The planner qualifies its
  own references to the source, and qualified names don't resolve to aliases.
- User-defined functions are created by the database operator and are outside
  the contract. Operators should run hypequery as a `readonly` user without
  UDFs that read tables.
- A scoped SQL source still relies on its tenant column holding each row's real
  tenant in storage, exactly as a table source relies on its tenant column.

## Conformance

`fixtures/field-sql-v1` pins accepted field SQL drawn from real models, one
rejection per field rule, and contract cases for foreign qualifiers on table
sources. `fixtures/sql-source-row-scope-v1` holds the cases that need an
RFC 0028 SQL source: a SQL source's alias as a qualifier, and scoped SQL
sources. They are a separate family so that an implementation without SQL
sources can announce the field-SQL rules. The TypeScript reference
implementation announces both families. Python announces `field-sql-v1`, and
gains `sql-source-row-scope-v1` when it implements RFC 0028.

## Implementations

- `@hypequery/protocol`: `analyzeProtocolFieldSql`,
  `protocolFieldSqlQualifiers`, and `analyzeProtocolSqlSource`'s
  `scopedColumns` option. `validateProtocolSqlExpression` and the deployment
  validators apply them.
- `@hypequery/datasets`: `dataset()` refuses field SQL and tenant-scoped SQL
  sources by these rules, with a message that names the field and the
  offending token. `assertDeployable`, and so `buildProtocolDeploymentContract`
  and `hypequery deploy`, re-checks the built dataset.
- `hypequery` (Python): `analyze_protocol_field_sql` and
  `protocol_field_sql_qualifiers` in `hypequery.protocol`.
  `validate_protocol_sql_expression` and the deployment validators apply them.
  `dataset()` refuses field SQL by these rules, with a message that names the
  field and the offending token.
