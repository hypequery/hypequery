/**
 * RFC 0033 dataset-level checks. The SQL-expression envelope can't see the
 * dataset, so two rules are checked here, where the source and tenant are
 * known:
 *
 * - field SQL may qualify a column only with the dataset's own source; and
 * - a tenant-scoped SQL source must keep every row in its own tenant.
 */
import { analyzeProtocolFieldSql, protocolFieldSqlQualifiers } from '../sql-expressions/field-sql-analysis.js';
import { DeploymentErrorCollector, attempt } from './collect.js';
import { deploymentError } from './errors.js';
import { analyzeProtocolSqlSource } from './sql-source-analysis.js';
import { isProtocolSqlSource } from './sql-source.js';
import type {
  ProtocolDatasetDimension,
  ProtocolDatasetMeasure,
  ProtocolDatasetTenantPolicy,
  ProtocolSqlSource,
} from './types.js';

/** Checks a validated dataset's field SQL qualifiers and, when scoped, its SQL source. */
export function validateDatasetRowScope(
  result: Record<string, unknown>,
  path: string,
  measureIndices: readonly number[] | undefined,
  issues?: DeploymentErrorCollector,
): void {
  const source = result.source as string | ProtocolSqlSource | undefined;
  if (source === undefined) return;
  const fail = (at: string) => attempt(issues, () => deploymentError('HQ_DEPLOYMENT_INVALID_REFERENCE', at));
  const qualifiers = protocolFieldSqlQualifiers(source);
  const check = (expression: { readonly sql: string; readonly dependencies: readonly string[] }, at: string) => {
    const analysis = analyzeProtocolFieldSql(expression.sql, { dependencies: expression.dependencies, qualifiers });
    if (!analysis.ok) fail(at);
  };
  for (const [index, dimension] of ((result.dimensions ?? []) as readonly ProtocolDatasetDimension[]).entries()) {
    if (dimension.source.kind === 'sql-expression') check(dimension.source, `${path}.dimensions[${index}].source.sql`);
  }
  for (const [index, measure] of ((result.measures ?? []) as readonly ProtocolDatasetMeasure[]).entries()) {
    if (measure.sql !== undefined) check(measure.sql, `${path}.measures[${measureIndices?.[index] ?? index}].sql.sql`);
  }

  const tenant = result.tenant as ProtocolDatasetTenantPolicy | undefined;
  if (isProtocolSqlSource(source) && tenant?.kind === 'required') {
    const analysis = analyzeProtocolSqlSource(source.sql, source.dependencies, { scopedColumns: [tenant.field] });
    if (!analysis.ok) attempt(issues, () => deploymentError('HQ_DEPLOYMENT_INVALID_VALUE', `${path}.source.sql`));
  }
}
