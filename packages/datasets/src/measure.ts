import { createMeasureHelper, createArgMeasureHelper, createPercentileMeasure, createMedianMeasure, createDerivedMeasure, createMergeMeasure } from './utils/base-measure-definition.js';
export { validatePercentileLevel } from './utils/base-measure-definition.js';
import { createShiftMeasure, type ShiftMeasureOptions } from './utils/shift-measure-definition.js';
import type {
  MeasureTimeInterval,
  TimeGrain,
  WindowMeasureDefinition,
  ShiftMeasureDefinition,
  NestedMeasureDefinition,
  TotalMeasureDefinition,
} from './types.js';
import { createWindowMeasure, type WindowMeasureOptions } from './utils/window-measure-definition.js';
import {
  createNestedMeasure,
  createTotalMeasure,
  type NestedMeasureOptions,
  type TotalMeasureOptions,
} from './utils/multi-stage-measure-definition.js';

export const measure = {
  sum: createMeasureHelper('sum'),
  count: createMeasureHelper('count'),
  countDistinct: createMeasureHelper('countDistinct'),
  /**
   * Estimated number of distinct values (ClickHouse `uniq`). Uses bounded
   * memory on high-cardinality columns; catalogs mark it `approximate`.
   */
  approxCountDistinct: createMeasureHelper('approxCountDistinct'),
  avg: createMeasureHelper('avg'),
  min: createMeasureHelper('min'),
  max: createMeasureHelper('max'),
  /** Approximate percentile of a numeric field (ClickHouse `quantile(level)`). */
  percentile: createPercentileMeasure,
  /** Median — sugar for `percentile(field, 0.5)`. */
  median: createMedianMeasure,
  /**
   * Value of `field` on the row where `by` is greatest (ClickHouse `argMax`).
   * The runtime value follows `field`'s type; aggregate result columns are
   * exposed as strings to match the dataset result contract.
   * Measure filters are not supported on argMax/argMin.
   */
  argMax: createArgMeasureHelper('argMax'),
  /** Value of `field` on the row where `by` is smallest (ClickHouse `argMin`). */
  argMin: createArgMeasureHelper('argMin'),
  /**
   * Finalize stored aggregate states: `measure.merge('uniq', 'users')` reads an
   * `AggregateFunction(uniq, …)` column of an AggregatingMergeTree table as
   * `uniqMerge(users)`. For `SimpleAggregateFunction` columns use the plain
   * measure (`measure.sum`, `measure.max`). Not usable through relationships,
   * with measure filters, or in published contracts.
   */
  merge: createMergeMeasure,
  /** Sample standard deviation (ClickHouse `stddevSamp`). */
  stddev: createMeasureHelper('stddev'),
  /** Sample variance (ClickHouse `varSamp`). */
  variance: createMeasureHelper('variance'),
  /** A formula over measures owned by this dataset. */
  derived: createDerivedMeasure,
  /** Evaluate a measure and its dependencies in an earlier aligned period. */
  shift: <const TMeasureName extends string>(baseMeasure: TMeasureName, interval: MeasureTimeInterval, options?: ShiftMeasureOptions): ShiftMeasureDefinition<TMeasureName> =>
    createShiftMeasure(baseMeasure, interval, options),
  /** Re-aggregate rows over a trailing interval of whole query buckets. */
  trailing: <const TMeasureName extends string>(baseMeasure: TMeasureName, interval: MeasureTimeInterval, options?: WindowMeasureOptions): WindowMeasureDefinition<TMeasureName> =>
    createWindowMeasure(baseMeasure, { trailing: { ...interval } }, options),
  /** Re-aggregate rows from the enclosing period's start through each bucket. */
  toDate: <const TMeasureName extends string>(baseMeasure: TMeasureName, grain: Exclude<TimeGrain, 'minute'>, options?: WindowMeasureOptions): WindowMeasureDefinition<TMeasureName> =>
    createWindowMeasure(baseMeasure, { toDate: grain }, options),
  /** Running sum/count/minimum/maximum over all rows through each bucket. */
  cumulative: <const TMeasureName extends string>(baseMeasure: TMeasureName, options?: WindowMeasureOptions): WindowMeasureDefinition<TMeasureName> =>
    createWindowMeasure(baseMeasure, { cumulative: true }, options),
  /**
   * Evaluate a measure per the query's grouping plus `grain`, then reduce those
   * values with `then` (RFC 0034): `measure.nested('units', { grain: ['sku'], then: 'max' })`
   * is the busiest SKU's units in each group. May read another nested or total measure.
   */
  nested: <const TMeasureName extends string>(measure: TMeasureName, options: NestedMeasureOptions): NestedMeasureDefinition<TMeasureName> =>
    createNestedMeasure(measure, options),
  /**
   * A measure at a coarser grouping, repeated on every row of it (RFC 0034):
   * `measure.total('units', { keep: ['product'] })` is each product's units on
   * every row of that product, whatever else the query groups by.
   */
  total: <const TMeasureName extends string>(measure: TMeasureName, options: TotalMeasureOptions): TotalMeasureDefinition<TMeasureName> =>
    createTotalMeasure(measure, options),
} as const;
