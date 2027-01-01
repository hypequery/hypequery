import { analyzeProtocolFieldSql, protocolFieldSqlQualifiers } from '@hypequery/protocol';
import type { AnyDatasetInstance } from '../types.js';
import type { RelationshipBuilderContext } from './relationship-builder-plan.js';

/** What makes `sql` unsafe beside a join and how to fix it, or undefined when every name is provably the dataset's own. */
function joinedSqlProblem(
  ds: AnyDatasetInstance,
  sql: string,
  joinCtx: RelationshipBuilderContext,
): string | undefined {
  // A relationship's target is in scope under the join alias, not its source.
  if (joinCtx.baseIsAlias) return `is written against "${ds.name}", which is joined under another name here.`;
  const own = protocolFieldSqlQualifiers(ds.sqlSource ? { alias: ds.sqlSource.alias } : ds.source);
  const analysis = analyzeProtocolFieldSql(sql, { qualifiers: own });
  // dataset() already refuses this; never splice what can't be read.
  if (!analysis.ok) return `could not be checked (${analysis.reason}).`;
  const [bare] = analysis.unqualified;
  if (bare !== undefined) {
    return `reads ${analysis.unqualified.map(name => `"${name}"`).join(', ')} without a table name, so it could read a `
      + `joined table's column instead. Qualify every column with the dataset's own source (${own[own.length - 1]}.${bare}).`;
  }
  // Compared without case: Postgres folds an unquoted qualifier.
  const segments = new Set(analysis.qualifiers.flatMap(qualifier => qualifier.toLowerCase().split('.')));
  const shadow = joinCtx.joins.find(join => segments.has(join.relationship.toLowerCase()));
  return shadow && `uses a qualifier that is also the name of the joined relationship "${shadow.relationship}". Rename the relationship.`;
}

/**
 * Field SQL is emitted verbatim, so with relationship joins in scope a bare
 * `price` may bind to a joined table's `price`. Accept only SQL that cannot:
 * every column is qualified with the dataset's own source, and no joined
 * relationship shares that qualifier. Such SQL reads the same base row the
 * tenant predicate applies to, exactly as the planner's own references do.
 */
export function assertSqlSafeUnderJoins(
  kind: 'dimension' | 'measure',
  name: string,
  sql: string,
  ds: AnyDatasetInstance,
  joinCtx?: RelationshipBuilderContext,
): void {
  const problem = joinCtx && joinedSqlProblem(ds, sql, joinCtx);
  if (problem === undefined) return;
  throw new Error(
    `SQL-backed ${kind} "${name}" cannot be combined with relationship joins: its expression ("${sql}") ${problem} `
    + 'Without that change, query it without relationship fields.',
  );
}
