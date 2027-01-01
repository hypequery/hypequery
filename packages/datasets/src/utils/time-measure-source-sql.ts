import { rewriteSelectedDimension } from './dimension-selection-overrides.js';
import { scopedDatasetSource } from './scoped-dataset-source.js';
import { resolveRelationshipMeasure } from './relationship-measures.js';
import { relationshipMeasureExpressions } from './relationship-measure-sql.js';
import { canonicalTimezone, queryTimeFilter, queryTimeSql } from './query-timezone.js';
import type { AnyDatasetInstance, DatasetFilterNode, DatasetQuery, MeasureDefinition, MetricFilter } from '../types.js';
import { applyFilterTree, applyWherePredicate } from './filter-predicate-tree.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import { resolveDimensionExpression, resolveFilterField } from '../query-planner.js';
import { buildRelationshipBuilderContext } from './relationship-builder-plan.js';
import { segmentFilters } from './segments.js';
import { getBaseMeasure } from './dataset-measures.js';
import { measureToAggregationSpec } from './dataset-normalization.js';
import { applyFilteredAggregationExpression } from './filtered-aggregation-sql.js';
import { assertSqlSafeUnderJoins } from './sql-under-joins.js';
import type { StatementParameters } from './statement-parameters.js';
import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import { scanBoundField, type TimeMeasureScanBounds } from './time-measure-scan-bounds.js';

export interface TimeMeasureSqlDimension {
  name: string;
  alias: string;
}

export interface TimeMeasureSqlBase {
  name: string;
  definition: MeasureDefinition;
  value: string;
  arg: string;
}

export interface TimeMeasureSqlSource {
  ctes: string[];
  dimensions: TimeMeasureSqlDimension[];
  /** Raw (never `other`-rewritten) local dimensions a multi-stage measure groups by. */
  grains: TimeMeasureSqlDimension[];
  bases: TimeMeasureSqlBase[];
  rowAlias: string;
  /** Canonical IANA name of the zone `_hq_time` is converted to. */
  timezone: string;
}

/** What a multi-stage plan (RFC 0034) adds to the scoped source rows. */
export interface TimeMeasureSourceExtras {
  /** Local dimensions read raw, under their own aliases, for `grain`. */
  readonly grainDimensions?: readonly string[];
  /**
   * `required` (the time-series planner) drops rows without a time and needs a
   * time key. `optional` keeps them, and reads no time on a dataset without one.
   */
  readonly time?: 'required' | 'optional';
  /**
   * Appended to the CTE names (`_hq_raw`, `_hq_source`), for a second scoped
   * source with fewer caller filters (RFC 0034 `removeFilters`).
   */
  readonly suffix?: string;
  /** Conservative instant bounds on the rows the query can read (a time-key scan bound). */
  readonly scanBounds?: TimeMeasureScanBounds;
}

/**
 * The query timezone as a SQL expression for `_hq_source` time, read from a
 * zero-row scalar without scanning. `timezone` is the canonical IANA name.
 */
export function sourceTimezoneSql(dialect: DatasetSqlDialectRules, timezone: string): string {
  return dialect.timezoneOf(dialect.assumeNotNull('(SELECT _hq_time FROM _hq_source LIMIT 0)'), timezone);
}

/** Isolate authored expressions, joins, tenancy and filters from internal SQL aliases. */
export function buildTimeMeasureSourceSql(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  baseNames: Iterable<string>,
  filters: readonly DatasetFilterNode[],
  options: DatasetQueryExecutionOptions,
  statement: StatementParameters,
  extras: TimeMeasureSourceExtras = {},
): TimeMeasureSqlSource {
  const { dialect } = statement;
  const bases: TimeMeasureSqlBase[] = [];
  const joinCtx = buildRelationshipBuilderContext(ds, query, options.context, dialect);
  const timeRequired = (extras.time ?? 'required') === 'required';
  const readsTime = timeRequired || ds.timeKey !== undefined;
  // Keep source expressions in their own SELECT scope: internal aliases cannot
  // capture authored SQL identifiers, even if a physical column shares a name.
  let raw = scopedDatasetSource({
    builderFactory: options.builderFactory, ds, context: options.context, joinCtx, dialect, timezone: query.timezone,
  });
  const dims = (query.dimensions ?? []).map((name, i) => ({ name, alias: `_hq_d${i}` }));
  const grains = (extras.grainDimensions ?? []).map((name, i) => ({ name, alias: `_hq_g${i}` }));
  const sourceParts = readsTime ? [resolveDimensionExpression(ds, ds.timeKey!, joinCtx, dialect)] : [];
  for (const dimension of dims) {
    // RFC 0026 `other` regroups a selected dimension; nothing else reads the rewrite.
    sourceParts.push(rewriteSelectedDimension(ds, dimension.name, resolveDimensionExpression(ds, dimension.name, joinCtx, dialect)));
  }
  // A grain is a fact about the rows, so it reads source values, never the rewrite.
  for (const grain of grains) sourceParts.push(resolveDimensionExpression(ds, grain.name, joinCtx, dialect));
  for (const name of baseNames) {
    const related = name.includes('.') ? resolveRelationshipMeasure(ds, name) : undefined;
    const definition = related?.definition ?? getBaseMeasure(ds.measures, name);
    if (!definition) throw new Error(`Window input "${name}" is not a base measure.`);
    const spec = measureToAggregationSpec(name, definition);
    if (spec.sql) assertSqlSafeUnderJoins('measure', name, spec.sql, ds, joinCtx);
    const value = `_hq_v${bases.length}`;
    const arg = `_hq_a${bases.length}`;
    bases.push({ name, definition, value, arg });
    const expressions = related ? relationshipMeasureExpressions(ds, name, joinCtx!, dialect) : undefined;
    const expression = expressions?.field ?? spec.sql ?? resolveDimensionExpression(ds, spec.field, joinCtx, dialect);
    sourceParts.push(expressions ? expression : applyFilteredAggregationExpression(ds, spec, expression, joinCtx, dialect));
    sourceParts.push(expressions?.arg ?? (spec.argField ? resolveDimensionExpression(ds, spec.argField, joinCtx, dialect) : 'NULL'));
  }
  // A positional tuple isolates internal names from the source table's names.
  const sourceIdentifiers = [
    ...sourceParts,
    ...Object.keys(ds.dimensions),
    ...Object.values(ds.dimensions).map(dimension => dimension.sql ?? dimension.column ?? ''),
    ...Object.values(ds.filters).map(filter => filter.field ?? ''),
    ds.tenantKey ?? '',
  ];
  let rowAlias = '_hq_row';
  while (sourceIdentifiers.some(text => text.includes(rowAlias))) rowAlias += '_';
  raw = raw.select(dialect.isolateColumns(rowAlias, sourceParts));
  // The time axis already consumed every time-key bound, so these are the
  // remaining caller filters.
  raw = applyFilterTree(raw, filters, filter => (
    queryTimeFilter(dialect, ds, filter, resolveFilterField(ds, filter.field, joinCtx, dialect), query.timezone)
  ));
  // Skip rows no output bucket can read; the planned SQL still filters exactly.
  const { scanBounds } = extras;
  if (scanBounds) {
    // The bounds compare the time key the source reads; the dimension behind
    // it only says the values are timestamps.
    const field = scanBoundField(ds);
    const time = resolveDimensionExpression(ds, ds.timeKey!, joinCtx, dialect);
    const bounds: MetricFilter[] = [
      ...(scanBounds.lower ? [{ field, operator: 'gte' as const, value: scanBounds.lower }] : []),
      { field, operator: 'lt' as const, value: scanBounds.upper },
    ];
    for (const bound of bounds) {
      for (const predicate of queryTimeFilter(dialect, ds, bound, time, query.timezone, { field: 'dimension' })) {
        raw = applyWherePredicate(raw, predicate);
      }
    }
  }
  for (const filter of segmentFilters(ds, query.segments)) {
    const predicates = queryTimeFilter(dialect, ds, filter, resolveDimensionExpression(ds, filter.field, joinCtx, dialect), query.timezone, { field: 'dimension' });
    for (const predicate of predicates) {
      raw = applyWherePredicate(raw, predicate);
    }
  }
  const rawSql = statement.embedBuilder(raw);
  // Isolated columns are 1-based: the time (when read), dimensions, grains, then a value and arg per base.
  const first = readsTime ? 2 : 1;
  const time = dialect.isolatedColumn(rowAlias, 1);
  const sourceColumns = readsTime
    ? [`${queryTimeSql(dialect, timeRequired ? dialect.assumeNotNull(time) : time, query.timezone)} AS _hq_time`]
    : [];
  dims.forEach((dimension, i) => sourceColumns.push(`${dialect.isolatedColumn(rowAlias, i + first)} AS ${dimension.alias}`));
  grains.forEach((grain, i) => sourceColumns.push(`${dialect.isolatedColumn(rowAlias, dims.length + i + first)} AS ${grain.alias}`));
  bases.forEach((base, i) => {
    const valuePosition = dims.length + grains.length + first + i * 2;
    sourceColumns.push(`${dialect.isolatedColumn(rowAlias, valuePosition)} AS ${base.value}`);
    sourceColumns.push(`${dialect.isolatedColumn(rowAlias, valuePosition + 1)} AS ${base.arg}`);
  });
  // Without a column, the SELECT list is never empty.
  if (sourceColumns.length === 0) sourceColumns.push('1 AS _hq_one');
  const where = timeRequired ? ` WHERE ${dialect.isNotNull(time)}` : '';
  const suffix = extras.suffix ?? '';
  return {
    ctes: [
      `_hq_raw${suffix} AS (${rawSql})`,
      `_hq_source${suffix} AS (SELECT ${sourceColumns.join(', ')} FROM _hq_raw${suffix}${where})`,
    ],
    dimensions: dims,
    grains,
    bases,
    rowAlias,
    timezone: canonicalTimezone(query.timezone),
  };
}
