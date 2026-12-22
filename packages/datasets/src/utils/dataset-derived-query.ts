import { queryMeasureDefinitions } from './relationship-measures.js';
import { semanticOrderDirection } from './semantic-query-syntax.js';
import { measureDependencyNames } from './measure-dependencies.js';
import { derivedExpressionSql } from './derived-measure-sql.js';
import { baseMeasureNames, getBaseMeasure, getDerivedMeasure } from './dataset-measures.js';
import type { AnyDatasetInstance, DatasetQuery } from '../types.js';
import type { QueryBuilderLike } from '../query-builder-protocol.js';
import { resolveDatasetSqlDialect } from './dataset-sql-dialect.js';
import { validateDatasetQueryInput } from './dataset-query-validation.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import { datasetHavingSql } from './dataset-having.js';
import { StatementParameters, type PlannedStatement } from './statement-parameters.js';
import { buildMultiStageDatasetSql, usesMultiStagePlan } from './multi-stage-dataset-sql.js';
import { renderedPeriod } from './period-order.js';

type BuildBaseQuery = (
  dataset: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
) => QueryBuilderLike;

export function hasSelectedDerivedMeasure(ds: AnyDatasetInstance, query: DatasetQuery): boolean {
  return (query.measures ?? []).some(name => getDerivedMeasure(ds.measures, name) !== undefined);
}

/**
 * True when the query needs an outer query over the grouped result: derived
 * measures are computed there, `having` conditions filter there, and nested
 * and total measures (RFC 0034) are joined on there.
 */
export function needsOuterDatasetQuery(ds: AnyDatasetInstance, query: DatasetQuery): boolean {
  return hasSelectedDerivedMeasure(ds, query) || (query.having?.length ?? 0) > 0 || usesMultiStagePlan(ds, query);
}

export function buildDerivedDatasetSql(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
  buildBaseQuery: BuildBaseQuery,
): PlannedStatement {
  // RFC 0034: nested and total measures are evaluated in grouped stages.
  if (usesMultiStagePlan(ds, query)) return buildMultiStageDatasetSql(ds, query, options);
  const validation = validateDatasetQueryInput(ds, query, options.context);
  if (!validation.valid) {
    throw new Error(`Invalid dataset query: ${validation.errors.join('; ')}`);
  }

  const dialect = resolveDatasetSqlDialect(options.builderFactory);
  const selected = query.measures ?? baseMeasureNames(ds.measures);
  const baseMeasures = measureDependencyNames(queryMeasureDefinitions(ds, selected), selected).filter(name => name.includes('.') || getBaseMeasure(ds.measures, name));
  const resolve = (name: string): string => {
    const derived = getDerivedMeasure(ds.measures, name);
    return derived ? `(${derivedExpressionSql(dialect, derived, resolve)})` : dialect.quoteIdentifier(name);
  };
  const inner = buildBaseQuery(ds, {
    ...query,
    measures: [...baseMeasures],
    having: undefined,
    orderBy: undefined,
    limit: undefined,
    offset: undefined,
  }, { ...options, executionLimit: undefined, skipDefaultOrderBy: true, periodAsBucket: true });
  const parameters = new StatementParameters(dialect);
  const base = parameters.embedBuilder(inner);

  const projections: string[] = [];
  // The grouped query keeps buckets; render them here and sort by the bucket.
  const period = dialect.quoteIdentifier('period');
  const rendered = query.by ? renderedPeriod(dialect, period, query.by, query.timezone, options.periodAsBucket === true) : undefined;
  const sortColumn = (field: string) => (field === 'period' && rendered !== undefined ? `base.${period}` : dialect.quoteIdentifier(field));
  if (query.by) projections.push(rendered === undefined ? period : `${rendered} AS ${period}`);
  for (const dimension of query.dimensions ?? []) projections.push(dialect.quoteIdentifier(dimension));
  for (const name of selected) {
    const derived = getDerivedMeasure(ds.measures, name);
    projections.push(derived
      ? `${derivedExpressionSql(dialect, derived, resolve)} AS ${dialect.quoteIdentifier(name)}`
      : dialect.quoteIdentifier(name));
  }
  let text = `WITH base AS (${base}) SELECT ${projections.join(', ')} FROM base`;

  // Conditions read the same expression the projection does, never the output
  // alias, so the predicate stays valid on dialects without alias resolution.
  if (query.having?.length) {
    text += ` WHERE ${datasetHavingSql(query.having, resolve, parameters)}`;
  }

  if (query.orderBy?.length) {
    text += ` ORDER BY ${query.orderBy.map(order => (
      dialect.orderTerm(sortColumn(order.field), semanticOrderDirection(order.direction))
    )).join(', ')}`;
  } else if (query.by) {
    text += ` ORDER BY ${dialect.orderTerm(sortColumn('period'), 'ASC')}`;
  }
  const limit = options.executionLimit ?? query.limit;
  text += dialect.paginate(limit, query.offset);
  return { text, parameters };
}
