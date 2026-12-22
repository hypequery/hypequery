import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { TimeGrain } from '../types.js';
import { zonedDatasetSqlDialect } from './dataset-sql-dialect.js';
import { canonicalTimezone } from './query-timezone.js';

/**
 * The hidden column a statement sorts by when its `period` is rendered from
 * the bucket (Postgres renders an instant as a wall-clock time, which repeats
 * in a DST fall-back). Never part of a result.
 */
export const PERIOD_ORDER_COLUMN = '_hq_period_order';

/**
 * `column` rendered as the result `period`, or `undefined` when the engine
 * returns the bucket as it is (ClickHouse) or the caller keeps buckets for an
 * outer stage. Rendering is last, so every sort before it reads the bucket.
 */
export function renderedPeriod(
  dialect: DatasetSqlDialectRules,
  column: string,
  grain: TimeGrain,
  timezone: string | undefined,
  keepBucket: boolean,
): string | undefined {
  if (keepBucket) return undefined;
  const rendered = zonedDatasetSqlDialect(dialect, canonicalTimezone(timezone)).periodValue(column, grain);
  return rendered === column ? undefined : rendered;
}
