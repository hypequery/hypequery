import { queryMeasureDefinitions } from './relationship-measures.js';
import { buildCompositeTimeMeasureSql } from './composite-time-measure-sql.js';
import { measureDependencyNames } from './measure-dependencies.js';
import type { AnyDatasetInstance, DatasetQuery } from '../types.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import { baseMeasureNames, getBaseMeasure, getDerivedMeasure, isMultiStageMeasure, isShiftMeasure, isWindowMeasure } from './dataset-measures.js';
import { selectedTimeMeasures } from './time-query-measures.js';
import { analyzeTimeMeasureAxis } from './time-measure-axis.js';
import { validateDatasetQueryInput } from './dataset-query-validation.js';
import { resolveDatasetSqlDialect, zonedDatasetSqlDialect } from './dataset-sql-dialect.js';
import { canonicalTimezone } from './query-timezone.js';
import { assertRawSqlForDialect } from './raw-sql-dialect-check.js';
import { StatementParameters, type PlannedStatement } from './statement-parameters.js';
import { shiftBucketCtes } from './shift-measure-sql.js';
import { buildTimeMeasureSourceSql } from './time-measure-source-sql.js';
import { timeMeasureScanBounds } from './time-measure-scan-bounds.js';
import { buildTimeMeasureAxisSql } from './time-measure-axis-sql.js';
import { buildTimeMeasureValuesSql, windowMeasureRowsSql, windowScanStartSql } from './time-measure-values-sql.js';
import { buildTimeMeasureResultSql } from './time-measure-result-sql.js';
import { addBucketsSql } from './time-bucket-step-sql.js';

/** A time-measure statement and the axis check that must run before it. */
export interface PlannedTimeMeasureStatements {
  readonly statement: PlannedStatement;
  readonly preflight: PlannedStatement;
}

/** Plan source rows → output axis → window/shift values → final projection. */
export function buildTimeMeasureDatasetSql(
  ds: AnyDatasetInstance,
  input: DatasetQuery,
  options: DatasetQueryExecutionOptions,
): PlannedTimeMeasureStatements {
  // Validate the selection as written: `maxMeasures` bounds an explicit list,
  // not the default set an omitted one stands for (RFC 0029 `fill`).
  const validation = validateDatasetQueryInput(ds, input, options.context);
  if (!validation.valid) throw new Error(`Invalid dataset query: ${validation.errors.join('; ')}`);
  // A filled series fills only the measures it names, so name the defaults.
  const query = input.measures === undefined ? { ...input, measures: baseMeasureNames(ds.measures) } : input;
  const engine = resolveDatasetSqlDialect(options.builderFactory);
  assertRawSqlForDialect(ds, engine);
  // Every time-measure expression is planned in the query timezone.
  const dialect = zonedDatasetSqlDialect(engine, canonicalTimezone(query.timezone));
  const { axis } = analyzeTimeMeasureAxis(
    ds, options.seriesLimit === undefined ? query : { ...query, limit: options.seriesLimit },
  );
  if (!axis || !ds.timeKey) throw new Error('Window measures require a bounded time axis.');

  const dependencies = measureDependencyNames(queryMeasureDefinitions(ds, query.measures ?? []), query.measures ?? []);
  const composite = dependencies.some(name => {
    const definition = ds.measures[name];
    // RFC 0034: a nested or total measure is a leaf evaluated in stages.
    if (isMultiStageMeasure(definition)) return true;
    if (isShiftMeasure(definition)) return !getBaseMeasure(ds.measures, definition.measure);
    const derived = getDerivedMeasure(ds.measures, name);
    return derived && Object.values(derived.uses).some(input => getDerivedMeasure(ds.measures, input));
  });
  const parameters = new StatementParameters(dialect);
  if (composite) return buildCompositeTimeMeasureSql(ds, query, options, axis, parameters);

  const timeMeasures = selectedTimeMeasures(ds, query);
  const windows = [...timeMeasures.values()].filter(isWindowMeasure);
  const shifts = [...timeMeasures.values()].filter(isShiftMeasure);
  const needed = new Set((query.measures ?? []).filter(name => !getDerivedMeasure(ds.measures, name)));
  for (const name of query.measures ?? []) {
    const derived = getDerivedMeasure(ds.measures, name);
    if (derived) Object.values(derived.uses).forEach(input => needed.add(input));
  }
  const baseNames = new Set([...needed].map(name => timeMeasures.get(name)?.measure ?? name));

  const source = buildTimeMeasureSourceSql(
    ds, query, baseNames, axis.filters, options, parameters, { scanBounds: timeMeasureScanBounds(ds, query, axis) },
  );
  const timeAxis = buildTimeMeasureAxisSql(parameters, source, axis, shifts);
  const shiftedInputs = new Map<string, ReturnType<typeof shiftBucketCtes>>();
  [...needed].forEach((name, index) => {
    const measure = timeMeasures.get(name);
    if (isShiftMeasure(measure)) shiftedInputs.set(name, shiftBucketCtes(dialect, measure, axis, index));
  });

  // Scan only requested populations: intervening rows must not introduce dimensions.
  const end = addBucketsSql(dialect, '_hq_last', 1, axis.grain);
  const populations: string[] = [];
  if (timeMeasures.size === 0) {
    // A plain filled series (RFC 0029) reads the exact range, measures or
    // none: a row before a partial first bucket's start must not add a
    // dimension combination the range never held.
    populations.push(`(_hq_time ${axis.lowerInclusive ? '>=' : '>'} _hq_lower AND _hq_time ${axis.upperInclusive ? '<=' : '<'} _hq_upper)`);
  } else if ([...needed].some(name => name.includes('.') || getBaseMeasure(ds.measures, name))) {
    populations.push(`(_hq_time >= _hq_first AND _hq_time < ${end})`);
  }
  if (windows.length) {
    const starts = windows.filter(window => !window.cumulative)
      .map(window => windowScanStartSql(dialect, window, axis.grain));
    const lower = windows.some(window => window.cumulative)
      ? '' : ` AND _hq_time >= ${dialect.least(...starts)}`;
    populations.push(`(_hq_time < ${end}${lower})`);
  }
  for (const shifted of shiftedInputs.values()) populations.push(`(_hq_time IN (${shifted.sourceTimesSql}))`);
  const scanCte = `_hq_scanned AS (SELECT * FROM _hq_source CROSS JOIN _hq_bounds WHERE ${populations.join(' OR ')})`;

  const inputs = [...needed].map(name => {
    const timeMeasure = timeMeasures.get(name);
    const window = isWindowMeasure(timeMeasure) ? timeMeasure : undefined;
    const base = source.bases.find(base => base.name === (timeMeasure?.measure ?? name));
    if (!base) throw new Error(`Missing base input for measure "${name}".`);
    if (isShiftMeasure(timeMeasure)) {
      const shifted = shiftedInputs.get(name)!;
      return { name, base, rowsSql: shifted.rowsSql, restrictToAxis: false };
    }
    return { name, base, window, rowsSql: windowMeasureRowsSql(dialect, window, axis) };
  });
  const values = buildTimeMeasureValuesSql(dialect, source.dimensions, inputs, axis, options.periodAsBucket === true);
  const text = buildTimeMeasureResultSql(
    ds, query, options, source.dimensions,
    [...source.ctes, ...timeAxis.ctes, ...[...shiftedInputs.values()].flatMap(input => input.ctes), scanCte, ...values],
    `${timeAxis.guard} + ${timeAxis.rangeGuard} + ${timeAxis.postSeriesGuard}`,
  );
  return { statement: { text, parameters }, preflight: { text: timeAxis.timeAxisSql, parameters } };
}
