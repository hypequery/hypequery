/**
 * The source scan bound of a time-measure query must keep every row any
 * output bucket reads: window lookbacks, composed shifts, all history for
 * cumulative measures, and any query-zone offset.
 */

import { describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../clickhouse/src/index.js';
import { dataset } from '../dataset.js';
import { createDatasetClient } from '../executor.js';
import { dimension } from '../field.js';
import { measure } from '../measure.js';
import type { TimeGrain } from '../types.js';
import { scanBoundField, timeMeasureScanBounds } from '../utils/time-measure-scan-bounds.js';

const DAY = 86_400_000;

const Events = dataset('events', {
  source: 'events',
  timeKey: 'time',
  dimensions: { time: dimension.timestamp({ column: 'event_at' }), amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    rolling: measure.trailing('revenue', { amount: 7, unit: 'day' }),
    prior: measure.shift('revenue', { amount: 1, unit: 'month' }),
    priorRolling: measure.shift('rolling', { amount: 1, unit: 'month' }),
    priorYearOfPrior: measure.shift('prior', { amount: 1, unit: 'year' }),
    running: measure.cumulative('revenue'),
    monthToDate: measure.toDate('revenue', 'month'),
  },
});

const LOWER = '2026-03-01T00:00:00Z';
const UPPER = '2026-04-01T00:00:00Z';

function bounds(measures: string[], grain: TimeGrain = 'day') {
  const result = timeMeasureScanBounds(Events, { by: grain, measures } as never, { lower: LOWER, upper: UPPER, grain });
  return {
    lower: result?.lower ? Date.parse(LOWER) - Date.parse(result.lower) : undefined,
    upper: result ? Date.parse(result.upper) - Date.parse(UPPER) : undefined,
  };
}

describe('timeMeasureScanBounds', () => {
  it('widens by one grain and the zone margin on both sides', () => {
    expect(bounds(['revenue'])).toEqual({ lower: DAY + 2 * DAY, upper: DAY + 2 * DAY });
    expect(bounds(['revenue'], 'month')).toEqual({ lower: 31 * DAY + 2 * DAY, upper: 31 * DAY + 2 * DAY });
  });

  it('reaches back over the longest trailing or to-date window', () => {
    expect(bounds(['rolling']).lower).toBe(DAY + 7 * DAY + 2 * DAY);
    expect(bounds(['monthToDate', 'rolling']).lower).toBe(DAY + 31 * DAY + 2 * DAY);
  });

  it('adds a shifted window to its shift', () => {
    expect(bounds(['priorRolling']).lower).toBe(DAY + 7 * DAY + 31 * DAY + 2 * DAY);
  });

  it('composes shifts of shifts', () => {
    expect(bounds(['priorYearOfPrior']).lower).toBe(DAY + 31 * DAY + 366 * DAY + 2 * DAY);
  });

  it('drops the lower bound when a cumulative measure needs all history', () => {
    expect(bounds(['rolling', 'running'])).toEqual({ lower: undefined, upper: DAY + 2 * DAY });
  });

  it('covers every query-zone offset (UTC-12 to UTC+14) with its margin', () => {
    const { lower, upper } = bounds(['revenue']);
    expect(lower! - DAY).toBeGreaterThanOrEqual(14 * 3_600_000);
    expect(upper! - DAY).toBeGreaterThanOrEqual(12 * 3_600_000);
  });

  it('is absent without both axis bounds', () => {
    expect(timeMeasureScanBounds(Events, { by: 'day', measures: ['rolling'] } as never, { lower: LOWER, upper: undefined, grain: 'day' } as never)).toBeUndefined();
  });
});

describe('scan bounds on a time key that names a physical column', () => {
  const Physical = dataset('physical', {
    source: 'events',
    timeKey: 'created_at',
    dimensions: { createdAt: dimension.timestamp({ column: 'created_at' }), amount: dimension.number() },
    measures: { revenue: measure.sum('amount'), rolling: measure.trailing('revenue', { amount: 7, unit: 'day' }) },
  });
  const Named = dataset('named', {
    source: 'events',
    timeKey: 'createdAt',
    dimensions: { createdAt: dimension.timestamp({ column: 'created_at' }), amount: dimension.number() },
    measures: { revenue: measure.sum('amount'), rolling: measure.trailing('revenue', { amount: 7, unit: 'day' }) },
  });

  it('filters through the timestamp dimension behind the column', () => {
    expect(scanBoundField(Physical)).toBe('createdAt');
    expect(scanBoundField(Named)).toBe('createdAt');
  });

  it('compiles the same source bounds as a time key naming the dimension', () => {
    const db = createQueryBuilder({ adapter: { name: 'recording', async query<T>() { return [] as T[]; } } });
    const client = createDatasetClient({ queryBuilder: db });
    const query = {
      by: 'day', measures: ['rolling'],
      filters: [{ field: 'createdAt', operator: 'between', value: [LOWER, UPPER] }],
    };
    const physical = client.compileDataset(Physical, query as never);
    const named = client.compileDataset(Named, query as never);
    expect(physical.sql).toBe(named.sql);
    expect(physical.parameters).toEqual(named.parameters);
  });

  it('bounds the physical column, not a dimension expression over it', () => {
    const Shifted = dataset('shifted', {
      source: 'events',
      timeKey: 'created_at',
      dimensions: {
        createdAt: dimension.timestamp({ column: 'created_at', sql: 'addYears(created_at, 1)' }),
        amount: dimension.number(),
      },
      measures: { revenue: measure.sum('amount'), rolling: measure.trailing('revenue', { amount: 7, unit: 'day' }) },
    });
    const db = createQueryBuilder({ adapter: { name: 'recording', async query<T>() { return [] as T[]; } } });
    const client = createDatasetClient({ queryBuilder: db });
    const { sql } = client.compileDataset(Shifted, {
      by: 'day', measures: ['rolling'],
      filters: [{ field: 'createdAt', operator: 'between', value: [LOWER, UPPER] }],
    } as never);
    const source = sql.slice(sql.indexOf('_hq_raw AS ('), sql.indexOf('_hq_source AS ('));
    expect(source).toContain("toDateTime64(events.created_at, 9, 'UTC') >= ?");
    expect(source).not.toContain('toDateTime64(addYears(created_at, 1)');
  });
});
