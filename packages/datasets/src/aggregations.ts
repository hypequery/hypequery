/**
 * Aggregation helpers: `AggregationSpec` objects, which metric definitions
 * used before datasets had measures. Superseded by `measure.*`.
 */

import type { AggregationSpec, AggregationType } from './types.js';
import { validatePercentileLevel } from './measure.js';
import { assertAggregateStateFunction, type AggregateStateFunction } from './utils/aggregate-state-functions.js';

function createAggregation(aggregation: AggregationType, field: string): AggregationSpec {
  return {
    __type: 'aggregation_spec',
    aggregation,
    field,
  };
}

/** @deprecated Use `measure.sum()` in the dataset's `measures`. Removed in 1.0. */
export function sum(field: string): AggregationSpec {
  return createAggregation('sum', field);
}

/** @deprecated Use `measure.count()` in the dataset's `measures`. Removed in 1.0. */
export function count(field: string): AggregationSpec {
  return createAggregation('count', field);
}

/** @deprecated Use `measure.countDistinct()` in the dataset's `measures`. Removed in 1.0. */
export function countDistinct(field: string): AggregationSpec {
  return createAggregation('countDistinct', field);
}

/**
 * Estimated distinct count (ClickHouse `uniq`).
 *
 * @deprecated Use `measure.approxCountDistinct()` in the dataset's `measures`. Removed in 1.0.
 */
export function approxCountDistinct(field: string): AggregationSpec {
  return createAggregation('approxCountDistinct', field);
}

/** @deprecated Use `measure.avg()` in the dataset's `measures`. Removed in 1.0. */
export function avg(field: string): AggregationSpec {
  return createAggregation('avg', field);
}

/** @deprecated Use `measure.min()` in the dataset's `measures`. Removed in 1.0. */
export function min(field: string): AggregationSpec {
  return createAggregation('min', field);
}

/** @deprecated Use `measure.max()` in the dataset's `measures`. Removed in 1.0. */
export function max(field: string): AggregationSpec {
  return createAggregation('max', field);
}

/**
 * Finalize the aggregate states stored in `field` with `stateFunction`'s `-Merge` combinator.
 *
 * @deprecated Use `measure.merge()` in the dataset's `measures`. Removed in 1.0.
 */
export function merge(stateFunction: AggregateStateFunction, field: string): AggregationSpec {
  assertAggregateStateFunction(stateFunction, `merge(…, "${field}")`);
  return { ...createAggregation('merge', field), stateFunction };
}

/**
 * Approximate percentile of a numeric field at `level` in [0, 1].
 *
 * @deprecated Use `measure.percentile()` in the dataset's `measures`. Removed in 1.0.
 */
export function percentile(field: string, level: number): AggregationSpec {
  validatePercentileLevel(level);
  return { ...createAggregation('percentile', field), level };
}

/**
 * Median — sugar for `percentile(field, 0.5)`.
 *
 * @deprecated Use `measure.median()` in the dataset's `measures`. Removed in 1.0.
 */
export function median(field: string): AggregationSpec {
  return percentile(field, 0.5);
}

/**
 * Value of `field` on the row where `by` is greatest.
 *
 * @deprecated Use `measure.argMax()` in the dataset's `measures`. Removed in 1.0.
 */
export function argMax(field: string, by: string): AggregationSpec {
  if (typeof by !== 'string' || by.trim().length === 0) {
    throw new Error('argMax(field, by) requires a "by" field.');
  }
  return { ...createAggregation('argMax', field), argField: by };
}

/**
 * Value of `field` on the row where `by` is smallest.
 *
 * @deprecated Use `measure.argMin()` in the dataset's `measures`. Removed in 1.0.
 */
export function argMin(field: string, by: string): AggregationSpec {
  if (typeof by !== 'string' || by.trim().length === 0) {
    throw new Error('argMin(field, by) requires a "by" field.');
  }
  return { ...createAggregation('argMin', field), argField: by };
}

/**
 * Sample standard deviation.
 *
 * @deprecated Use `measure.stddev()` in the dataset's `measures`. Removed in 1.0.
 */
export function stddev(field: string): AggregationSpec {
  return createAggregation('stddev', field);
}

/**
 * Sample variance.
 *
 * @deprecated Use `measure.variance()` in the dataset's `measures`. Removed in 1.0.
 */
export function variance(field: string): AggregationSpec {
  return createAggregation('variance', field);
}
