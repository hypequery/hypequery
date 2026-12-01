/**
 * RFC 0033: dimension and measure `sql` reads only the current row of the
 * dataset's own source. The runtime emits field SQL verbatim inside a query
 * whose tenant predicate and other row scope sit outside it, so a subquery,
 * join, table reference or lookup function there could read rows that scope
 * excludes. `dataset()` refuses those here with a message naming the field;
 * deployment validation refuses them again by contract path.
 */
import {
  analyzeProtocolFieldSql,
  protocolFieldSqlQualifiers,
  type ProtocolFieldSqlRefusal,
} from '@hypequery/protocol';
import type { AnyDatasetInstance } from '../types.js';

const MIGRATE = 'Model the read as a relationship, a SQL-sourced dataset, or a query calculation (total or nested) instead.';

const REFUSALS: Record<ProtocolFieldSqlRefusal, (detail: string | undefined) => string> = {
  'empty': () => 'is empty.',
  'invalid-character': () => 'contains a control character, a malformed number, or a non-ASCII character outside a quoted string or identifier.',
  'unterminated-literal': () => 'has an unterminated quoted literal.',
  'multiple-statements': () => 'contains ";". Field SQL is one expression.',
  'comment': () => 'contains a comment (--, # or /*). Field SQL is one expression without comments.',
  'placeholder': detail => `contains "${detail}". Field SQL is static: it takes no placeholders, parameters or heredoc strings.`,
  'unbalanced-parentheses': () => 'has unbalanced parentheses.',
  'forbidden-keyword': detail => `uses ${detail}. Field SQL is an expression over the current row: subqueries, `
    + `joins and other query clauses can read rows outside the dataset's tenant scope. ${MIGRATE} `
    + 'Quote a column with that name.',
  'alias': detail => `defines an alias ("${detail}"). ClickHouse aliases apply to the whole query, so field SQL `
    + 'may not define one; CAST(x AS Type) is the only AS it may use.',
  'forbidden-function': detail => `calls ${detail}(), which reads outside the current row (another table, a `
    + `dictionary, other rows of the block) or multiplies rows. ${MIGRATE}`,
  'table-reference': detail => `reads a table after IN ("${detail}"). The right side of IN must be a list of `
    + `literals, such as IN ('a', 'b'). ${MIGRATE}`,
  'foreign-qualifier': detail => `qualifies a column with "${detail}", which is not this dataset's source. `
    + 'Field SQL may qualify columns only with its own source; reach other tables through a relationship.',
  'undeclared-column': detail => `reads "${detail}", which its dependencies don't declare. List every column `
    + 'the expression reads in dependencies.',
};

/**
 * The reason a field's SQL is refused, as a sentence naming the field, or
 * undefined. Coverage is checked only when the field declares dependencies.
 */
export function fieldSqlError(
  kind: 'dimension' | 'measure',
  name: string,
  sql: string,
  dependencies: readonly string[] | undefined,
  qualifiers: readonly string[],
): string | undefined {
  const analysis = analyzeProtocolFieldSql(sql, { dependencies, qualifiers });
  return analysis.ok ? undefined : `${kind} "${name}" sql ${REFUSALS[analysis.reason](analysis.detail)}`;
}

/** Re-checks a built dataset's field SQL; returns the first problem as a sentence. */
export function datasetFieldSqlError(dataset: AnyDatasetInstance): string | undefined {
  const qualifiers = protocolFieldSqlQualifiers(dataset.sqlSource ? { alias: dataset.sqlSource.alias } : dataset.source);
  for (const [name, dimension] of Object.entries(dataset.dimensions)) {
    if (dimension.sql === undefined) continue;
    const error = fieldSqlError('dimension', name, dimension.sql, dimension.dependencies, qualifiers);
    if (error) return error;
  }
  for (const [name, measure] of Object.entries(dataset.measures)) {
    const sql = 'sql' in measure ? measure.sql as string | undefined : undefined;
    if (sql === undefined) continue;
    const dependencies = 'dependencies' in measure ? measure.dependencies as readonly string[] | undefined : undefined;
    const error = fieldSqlError('measure', name, sql, dependencies, qualifiers);
    if (error) return error;
  }
  return undefined;
}
