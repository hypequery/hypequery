/**
 * The planner for a dataset query that selects a nested or total measure
 * (RFC 0034), or a derived measure over one, without a time series.
 *
 * One scoped source CTE holds every row the query may read, with its
 * dimensions, the raw grain dimensions and the base measure inputs. Every
 * stage is evaluated from it (see `MultiStageEvaluator`), and the result is
 * the query's groups with each selected measure joined on, then `having`,
 * ordering and pagination.
 */

import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { AnyDatasetInstance, DatasetMeasureDefinition, DatasetQuery, TimeGrain } from '../types.js';
import { baseMeasureNames, getBaseMeasure, isMultiStageMeasure, isNestedMeasure } from './dataset-measures.js';
import { totalFilterScopes } from './total-filter-removal.js';
import { resolveDatasetSqlDialect, zonedDatasetSqlDialect } from './dataset-sql-dialect.js';
import { canonicalTimezone } from './query-timezone.js';
import { PERIOD_ORDER_COLUMN, renderedPeriod } from './period-order.js';
import { hiddenColumnName } from './hidden-column.js';
import { datasetHavingSql } from './dataset-having.js';
import { validateDatasetQueryInput } from './dataset-query-validation.js';
import { measureDependencyNames } from './measure-dependencies.js';
import { queryMeasureDefinitions } from './relationship-measures.js';
import { assertRawSqlForDialect } from './raw-sql-dialect-check.js';
import { semanticOrderDirection } from './semantic-query-syntax.js';
import { StatementParameters, type PlannedStatement } from './statement-parameters.js';
import { buildTimeMeasureSourceSql, sourceTimezoneSql, type TimeMeasureSqlSource } from './time-measure-source-sql.js';
import {
  MultiStageEvaluator,
  STAGE_VALUE,
  type MultiStageFillRange,
  type MultiStageRowSource,
  type StageKey,
} from './multi-stage-evaluation-sql.js';
import { resolveTimeAxisRange } from './time-axis-bounds.js';

/** Every measure `selected` reads, itself included, that is nested or total. */
export function selectedMultiStageMeasures(ds: AnyDatasetInstance, selected: readonly string[]): string[] {
  // A relationship measure is a base measure of its target, so only local names lead to one.
  const local = selected.filter(name => !name.includes('.') && Object.hasOwn(ds.measures, name));
  return measureDependencyNames(ds.measures, local).filter(name => isMultiStageMeasure(ds.measures[name]));
}

/** True when the query needs the multi-stage planner. */
export function usesMultiStagePlan(ds: AnyDatasetInstance, query: DatasetQuery): boolean {
  return selectedMultiStageMeasures(ds, query.measures ?? []).length > 0;
}

/** The local dimensions every nested measure `selected` reads groups by, in first-use order. */
export function multiStageGrainDimensions(ds: AnyDatasetInstance, selected: readonly string[]): string[] {
  const names = new Set<string>();
  for (const name of selectedMultiStageMeasures(ds, selected)) {
    const definition = ds.measures[name];
    if (isNestedMeasure(definition)) definition.grain.forEach(dimension => names.add(dimension));
  }
  return [...names];
}

/** Base measures (and relationship measures) the evaluation of `selected` aggregates. */
export function multiStageBaseInputs(ds: AnyDatasetInstance, selected: readonly string[]): string[] {
  const measures = queryMeasureDefinitions(ds, [...selected]);
  return measureDependencyNames(measures, [...selected])
    .filter(name => name.includes('.') || getBaseMeasure(ds.measures, name) !== undefined);
}

/** Refuse a multi-stage plan on a dialect it has not been verified on. */
export function assertMultiStageDialect(dialect: DatasetSqlDialectRules, names: readonly string[]): void {
  if (dialect.multiStageMeasures === true || names.length === 0) return;
  throw new Error(`Nested and total measures (${names.map(name => `"${name}"`).join(', ')}) are not supported on the "${dialect.name}" dialect.`);
}

/**
 * The keys of the scoped source a multi-stage evaluation groups by. A grain
 * that the query also selects reuses the selected column. With RFC 0026
 * `other`, that column holds the bucketed value, so the remainder is one
 * group in every stage, as it is for query-level `nested` (RFC 0032).
 */
export function multiStageRowSource(
  dialect: DatasetSqlDialectRules,
  rows: string,
  source: TimeMeasureSqlSource,
  options: {
    readonly fillRange?: MultiStageFillRange;
    readonly rowsForTotal?: MultiStageRowSource['rowsForTotal'];
  } = {},
): MultiStageRowSource {
  return {
    rows,
    fillRange: () => options.fillRange,
    ...(options.rowsForTotal === undefined ? {} : { rowsForTotal: options.rowsForTotal }),
    bases: new Map(source.bases.map(base => [base.name, base])),
    grainKey(dimension) {
      const selected = source.dimensions.find(entry => entry.name === dimension);
      if (selected) return { id: `d:${dimension}`, alias: selected.alias, expression: selected.alias, dimension };
      const grain = source.grains.find(entry => entry.name === dimension);
      if (!grain) throw new Error(`Grain dimension "${dimension}" is not in the multi-stage source.`);
      return { id: `g:${dimension}`, alias: grain.alias, expression: grain.alias, dimension };
    },
    timeKey(grain: TimeGrain) {
      return { id: `t:${grain}`, alias: `_hq_t_${grain}`, expression: dialect.truncateTime('_hq_time', grain), bucket: grain };
    },
  };
}

export function buildMultiStageDatasetSql(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
): PlannedStatement {
  const validation = validateDatasetQueryInput(ds, query, options.context);
  if (!validation.valid) throw new Error(`Invalid dataset query: ${validation.errors.join('; ')}`);
  // Zoned rules keep instants while grouping, so a repeated DST hour stays two hours.
  const dialect = zonedDatasetSqlDialect(resolveDatasetSqlDialect(options.builderFactory), canonicalTimezone(query.timezone));
  assertRawSqlForDialect(ds, dialect);
  const selected = query.measures ?? baseMeasureNames(ds.measures);
  assertMultiStageDialect(dialect, selectedMultiStageMeasures(ds, selected));
  const parameters = new StatementParameters(dialect);
  const bases = multiStageBaseInputs(ds, selected);
  const grainDimensions = multiStageGrainDimensions(ds, selected);
  const source = buildTimeMeasureSourceSql(
    ds, query, bases, query.filters ?? [], options, parameters, { grainDimensions, time: 'optional' },
  );
  // RFC 0034 `removeFilters`: one more scoped source per caller-filter scope a
  // total reads under, with the same columns and fewer caller filters.
  const scopes = totalFilterScopes(ds, selected, query.filters ?? []);
  const sourceOf = new Map<string, string>([[scopes.root, '_hq_source']]);
  const scopeOf = new Map<string, string>([['_hq_source', scopes.root]]);
  const unfilteredCtes: string[] = [];
  for (const [scope, filters] of scopes.scopes) {
    if (scope === scopes.root) continue;
    const suffix = `_t${sourceOf.size}`;
    const alternate = buildTimeMeasureSourceSql(
      ds, { ...query, filters: [...filters] }, bases, filters, options, parameters, { grainDimensions, time: 'optional', suffix },
    );
    unfilteredCtes.push(...alternate.ctes);
    sourceOf.set(scope, `_hq_source${suffix}`);
    scopeOf.set(`_hq_source${suffix}`, scope);
  }
  // A filled time grain counts calendar buckets in the query's one bounded range.
  const fills = selectedMultiStageMeasures(ds, selected).some(name => {
    const definition = ds.measures[name];
    return isNestedMeasure(definition) && definition.fillTimeGrain === true;
  });
  const range = !fills || ds.timeKey === undefined ? undefined : resolveTimeAxisRange(ds, query.filters ?? []);
  const bounds = range === undefined ? [] : [`_hq_ms_bounds AS (SELECT `
    + `${dialect.parseTimestamp(parameters.bind(range.start.text, 'string'), sourceTimezoneSql(dialect, source.timezone))} AS _hq_lower, `
    + `${dialect.parseTimestamp(parameters.bind(range.end.text, 'string'), sourceTimezoneSql(dialect, source.timezone))} AS _hq_upper)`];
  const fillRange: MultiStageFillRange | undefined = range === undefined ? undefined : {
    join: 'CROSS JOIN _hq_ms_bounds AS fb', lower: 'fb._hq_lower', upper: 'fb._hq_upper',
    upperInclusive: dialect.booleanLiteral(range.upperInclusive),
  };
  const evaluator = new MultiStageEvaluator(
    dialect, queryMeasureDefinitions(ds, [...selected]) as Record<string, DatasetMeasureDefinition>,
    multiStageRowSource(dialect, '_hq_source', source, {
      fillRange,
      rowsForTotal: (name, rows) => ({ rows: sourceOf.get(scopes.next(scopeOf.get(rows) ?? scopes.root, name))! }),
    }), '_hq_ms',
  );
  const keys: StageKey[] = [
    ...(query.by ? [{ id: 'period', alias: '_hq_period', expression: dialect.truncateTime('_hq_time', query.by), bucket: query.by }] : []),
    ...source.dimensions.map(dimension => ({
      id: `d:${dimension.name}`, alias: dimension.alias, expression: dimension.alias,
      // Every dimension, relationship ones included, is kept or dropped by name;
      // only time keys are always kept. `keep` never lists a qualified name, so it drops one.
      dimension: dimension.name,
    })),
  ];
  const groups = evaluator.groups(keys);
  const quote = dialect.quoteIdentifier;
  const joins = selected.map((name, index) => {
    const values = evaluator.evaluate(name, keys);
    if (keys.length === 0) return `CROSS JOIN ${values} AS m${index}`;
    return `LEFT JOIN ${values} AS m${index} ON ${keys.map(key => dialect.isNotDistinctFrom(`g.${key.alias}`, `m${index}.${key.alias}`)).join(' AND ')}`;
  });
  // Render the bucket last; a rendered period can repeat, so sort by the bucket.
  const rendered = query.by ? renderedPeriod(dialect, 'g._hq_period', query.by, query.timezone, options.periodAsBucket === true) : undefined;
  const outputNames = [...(query.by ? ['period'] : []), ...source.dimensions.map(dimension => dimension.name), ...selected];
  const orderColumn = hiddenColumnName(PERIOD_ORDER_COLUMN, outputNames);
  const orderKey = rendered === undefined ? [] : [`g._hq_period AS ${quote(orderColumn)}`];
  const projections = [
    ...(query.by ? [`${rendered ?? 'g._hq_period'} AS ${quote('period')}`] : []),
    ...source.dimensions.map(dimension => `g.${dimension.alias} AS ${quote(dimension.name)}`),
    ...selected.map((name, index) => `m${index}.${STAGE_VALUE} AS ${quote(name)}`),
    ...orderKey,
  ];
  const outputs = orderKey.length === 0
    ? '*'
    : outputNames.map(name => quote(name)).join(', ');
  const sortColumn = (field: string) => quote(field === 'period' && orderKey.length > 0 ? orderColumn : field);
  const ctes = [...source.ctes, ...unfilteredCtes, ...bounds, ...evaluator.ctes];
  let text = `WITH ${ctes.join(',\n')} SELECT ${outputs} FROM (SELECT ${projections.join(', ')} FROM ${groups} AS g ${joins.join(' ')}) AS _hq_result`;
  if (query.having?.length) text += ` WHERE ${datasetHavingSql(query.having, name => quote(name), parameters)}`;
  if (query.orderBy?.length) {
    text += ` ORDER BY ${query.orderBy.map(order => dialect.orderTerm(sortColumn(order.field), semanticOrderDirection(order.direction))).join(', ')}`;
  } else if (query.by) {
    text += ` ORDER BY ${dialect.orderTerm(sortColumn('period'), 'ASC')}`;
  }
  text += dialect.paginate(options.executionLimit ?? query.limit, query.offset);
  return { text, parameters };
}
