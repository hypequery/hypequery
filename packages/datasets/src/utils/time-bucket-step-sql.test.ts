import { describe, expect, it } from 'vitest';
import { clickhouseDatasetSqlDialect as ch } from './clickhouse-dataset-sql-dialect.js';
import { addBucketsSql, previousBucketSql } from './time-bucket-step-sql.js';

describe('bucket steps', () => {
  it('re-truncates hour steps onto the engine hour grid', () => {
    expect(addBucketsSql(ch, 'b', 'n', 'hour')).toBe('toStartOfHour(addHours(b, n))');
    expect(previousBucketSql(ch, 'b', 'hour')).toBe('toStartOfHour(subtractMinutes(b, 1))');
  });

  it.each([
    ['minute', 'Minutes'], ['day', 'Days'], ['week', 'Weeks'], ['month', 'Months'], ['quarter', 'Quarters'], ['year', 'Years'],
  ] as const)('keeps plain %s arithmetic', (grain, unit) => {
    expect(addBucketsSql(ch, 'b', 1, grain)).toBe(`add${unit}(b, 1)`);
    expect(previousBucketSql(ch, 'b', grain)).toBe(`subtract${unit}(b, 1)`);
  });
});
