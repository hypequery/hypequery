import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { TimeGrain } from '../types.js';

/**
 * Move a bucket start by whole buckets of its own grain.
 *
 * Hour buckets are not always 3600 seconds apart. When a zone's UTC offset
 * changes by a fraction of an hour (Australia/Lord_Howe moves 30 minutes),
 * the bucket after the change starts at the change itself and later buckets
 * start on whole wall-clock hours, so adding an hour to a bucket start can
 * land halfway through the next bucket. Truncating after the step keeps the
 * result on the engine's own hour grid, the one `truncateTime` groups rows by.
 * Where every hour is 3600 seconds the truncation changes nothing.
 *
 * ClickHouse moved its hour grid on those days in 26.12 (ClickHouse#131620);
 * truncating here follows whichever grid the server uses. Other grains already
 * step on calendar boundaries and keep their plain spelling.
 */
export function addBucketsSql(dialect: DatasetSqlDialectRules, bucket: string, amount: string | number, grain: TimeGrain): string {
  const moved = dialect.addTime(bucket, amount, grain);
  return grain === 'hour' ? dialect.truncateTime(moved, grain) : moved;
}

/**
 * The bucket before a bucket start. An hour bucket can be shorter than an
 * hour (the one starting at a 30-minute offset change), so stepping back a
 * whole hour could skip it; the hour start one minute earlier cannot. Offset
 * changes fall on whole minutes, so no bucket is shorter than that.
 */
export function previousBucketSql(dialect: DatasetSqlDialectRules, bucket: string, grain: TimeGrain): string {
  return grain === 'hour'
    ? dialect.truncateTime(dialect.subtractTime(bucket, 1, 'minute'), grain)
    : dialect.subtractTime(bucket, 1, grain);
}
