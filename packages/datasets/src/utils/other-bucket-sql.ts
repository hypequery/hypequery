/**
 * RFC 0026 `other`: the top-N ranking statement, and the dataset view whose
 * selected dimension reads `if(value IN top-N, value, label)`.
 *
 * Every row is regrouped from source, so every measure in the remainder row
 * is exact, `countDistinct` included. The ranking runs over the same filters,
 * segments and tenancy as the query, over its whole range rather than per
 * period, and never counts NULL as a top value.
 */

import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import type { AnyDatasetInstance } from '../types.js';
import { buildDatasetQueryBuilder } from './build-dataset-query-builder.js';
import { buildDerivedDatasetSql } from './dataset-derived-query.js';
import { withDimensionSelectionRewrite } from './dimension-selection-overrides.js';
import { OTHER_TOP_CTE } from './calculation-stage-sql.js';
import type { PlannedOther, QueryCalculationPlan } from './query-calculation-plan.js';
import type { PlannedStatement } from './statement-parameters.js';
import { UnsupportedQueryCalculationError } from './query-calculation-errors.js';

/**
 * Why this dialect cannot run the plan's stage, as one message, or undefined.
 * `limitBy`, `other`, joined share and total denominators and nested
 * calculations run only on engines that declare a `calculationStage`.
 */
export function unsupportedStageMessage(plan: QueryCalculationPlan, dialect: DatasetSqlDialectRules): string | undefined {
  if (dialect.calculationStage !== undefined) return undefined;
  const reasons = [
    ...(plan.limitBy === undefined ? [] : ['"limitBy"']),
    ...(plan.other === undefined ? [] : ['"other"']),
    ...(plan.shares.some(share => share.denominator !== undefined) ? ['a share of a non-additive measure'] : []),
    ...(plan.totals.some(total => total.denominator !== undefined && !total.filledCount) ? ['a total of a non-additive measure'] : []),
    ...(plan.totals.some(total => total.filledCount) ? ['a per-period total of a count over a filled series'] : []),
    ...(plan.nested.length === 0 ? [] : ['a nested calculation']),
  ];
  if (reasons.length === 0) return undefined;
  return `${reasons.join(', ')} ${reasons.length === 1 ? 'is' : 'are'} not supported on the "${dialect.name}" dialect.`;
}

export function assertStageSupported(plan: QueryCalculationPlan, dialect: DatasetSqlDialectRules): void {
  const message = unsupportedStageMessage(plan, dialect);
  if (message !== undefined) throw new UnsupportedQueryCalculationError([message]);
}

export function withOtherBucket(
  ds: AnyDatasetInstance,
  other: PlannedOther,
  dialect: DatasetSqlDialectRules,
): AnyDatasetInstance {
  const top = `SELECT ${dialect.quoteIdentifier(other.dimension)} FROM ${dialect.quoteIdentifier(OTHER_TOP_CTE)}`;
  const label = dialect.measureFilterLiteral(other.label);
  return withDimensionSelectionRewrite(ds, other.dimension, expression => dialect.ifElse(
    `${expression} IN (${top})`, dialect.calculationStage?.otherValue?.(expression) ?? expression, label,
  ));
}

export function otherRankingSql(
  ds: AnyDatasetInstance,
  other: PlannedOther,
  options: DatasetQueryExecutionOptions,
  dialect: DatasetSqlDialectRules,
): PlannedStatement {
  const ranked = buildDerivedDatasetSql(ds, other.ranking, options, buildDatasetQueryBuilder);
  const quote = dialect.quoteIdentifier;
  const dimension = quote(other.dimension);
  // Ties break on the value itself, so the list is deterministic; a NULL
  // measure ranks last on every engine.
  return {
    text: `SELECT ${dimension} FROM (${ranked.text}) AS ${quote('_hq_other_ranked')} WHERE ${dimension} IS NOT NULL`
      + ` ORDER BY ${dialect.orderTerm(quote(other.measure), 'DESC')}, ${dialect.orderTerm(dimension, 'ASC')} LIMIT ${other.n}`,
    parameters: ranked.parameters,
  };
}
