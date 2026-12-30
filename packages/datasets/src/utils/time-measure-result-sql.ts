import { semanticOrderDirection } from './semantic-query-syntax.js';
import type { AnyDatasetInstance, DatasetQuery, TimeGrain } from '../types.js';
import { PERIOD_ORDER_COLUMN, renderedPeriod } from './period-order.js';
import { hiddenColumnName } from './hidden-column.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import { resolveDatasetSqlDialect } from './dataset-sql-dialect.js';
import { getDerivedMeasure } from './dataset-measures.js';
import { derivedProjection } from './derived-measure-sql.js';
import type { TimeMeasureSqlDimension } from './time-measure-source-sql.js';

/** Evaluate formulas after aggregation, then apply output ordering and pagination. */
export function buildTimeMeasureResultSql(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
  dims: readonly TimeMeasureSqlDimension[],
  ctes: readonly string[],
  validationGuard: string,
  formulasEvaluated: boolean,
  grain: TimeGrain,
): string {
  const dialect = resolveDatasetSqlDialect(options.builderFactory);
  const quote = dialect.quoteIdentifier;
  const selected = query.measures ?? [];
  // `_hq_values` holds buckets: render them here and sort by the bucket. The
  // bucket is qualified, as ClickHouse reads a bare `period` as the rendered alias.
  const period = quote('period');
  const rendered = renderedPeriod(dialect, period, grain, query.timezone, options.periodAsBucket === true);
  const outputNames = ['period', ...dims.map(dimension => dimension.name), ...selected];
  const orderColumn = hiddenColumnName(PERIOD_ORDER_COLUMN, outputNames);
  const orderKey = rendered === undefined ? [] : [`_hq_values.${period} AS ${quote(orderColumn)}`];
  const projections = [
    rendered === undefined ? period : `${rendered} AS ${period}`,
    ...dims.map(dimension => quote(dimension.name)),
    ...selected.map(name => {
      const derived = getDerivedMeasure(ds.measures, name);
      return derived && !formulasEvaluated ? derivedProjection(dialect, name, derived) : quote(name);
    }),
    ...orderKey,
  ];
  // Keep toSQL independently guarded too. This branch produces no valid
  // result rows, and forces axis validation even when _hq_values is empty.
  const nullProjections = [...outputNames, ...(orderKey.length ? [orderColumn] : [])]
    .map(name => `NULL AS ${quote(name)}`).join(', ');
  const resultCte = `_hq_result AS (SELECT ${projections.join(', ')} FROM _hq_values`
    + ` UNION ALL SELECT ${nullProjections} FROM _hq_bounds WHERE ${validationGuard} = 1)`;
  let sql = `WITH ${[...ctes, resultCte].join(',\n')} SELECT ${outputNames.map(name => quote(name)).join(', ')} FROM _hq_result`;
  const order = query.orderBy?.length ? query.orderBy : [{ field: 'period', direction: 'asc' }];
  const sortColumn = (field: string) => quote(field === 'period' && orderKey.length ? orderColumn : field);
  sql += ` ORDER BY ${order.map(item => dialect.orderTerm(sortColumn(item.field), semanticOrderDirection(item.direction))).join(', ')}`;
  const limit = options.executionLimit ?? query.limit;
  sql += dialect.paginate(limit, query.offset);
  return sql;
}
