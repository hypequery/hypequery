import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../../clickhouse/src/index.js';
import { createDatasetClient, dataset, dimension, divide, measure } from '../../index.js';
import type { TimeGrain } from '../../types.js';
import { TEST_CONNECTION_CONFIG as config, runSql } from '../../../../../tests/clickhouse/harness.mjs';

interface PeriodCase { grain: TimeGrain; timezone: string; instant: string; period: string }

const { cases } = JSON.parse(readFileSync(
  new URL('../../../../../specs/datasets/period-format-v1.json', import.meta.url), 'utf8',
)) as { cases: PeriodCase[] };
const table = 'hq_period_format';
const client = createDatasetClient({
  queryBuilder: createQueryBuilder({ host: config.host, username: config.user, password: config.password, database: config.database }),
});
const Events = dataset('periodEvents', {
  source: table, timeKey: 'occurred_at',
  dimensions: { at: dimension.timestamp({ column: 'occurred_at' }) },
  measures: {
    rows: measure.count('occurred_at'),
    perRow: measure.derived({ uses: { rows: 'rows' }, formula: ({ rows }) => divide(rows, rows) }),
    running: measure.cumulative('rows'),
    allRows: measure.total('rows', { keep: [] }),
  },
});

// Python runs the same fixture; both must emit identical period text.
describe('period result form shared with Python', () => {
  beforeAll(async () => {
    await runSql(`CREATE TABLE ${table} (occurred_at DateTime64(3, 'UTC')) ENGINE=Memory`);
    const instants = [...new Set(cases.map(item => item.instant))];
    await runSql(`INSERT INTO ${table} VALUES ${instants.map(instant => `(parseDateTime64BestEffort('${instant}', 3, 'UTC'))`).join(', ')}`);
    await runSql(`CREATE VIEW ${table}_rollup AS SELECT occurred_at AS period FROM ${table}`);
  });
  afterAll(async () => {
    await runSql(`DROP VIEW IF EXISTS ${table}_rollup`);
    await runSql(`DROP TABLE IF EXISTS ${table}`);
  });

  it.each(cases)('renders a $grain bucket in $timezone as $period', async ({ grain, timezone, instant, period }) => {
    const result = await client.execute(Events, {
      by: grain, timezone, measures: ['rows'],
      filters: [{ field: 'at', operator: 'eq', value: instant }],
    });
    expect(result.data.map(row => row.period)).toEqual([period]);
  });

  it('keeps the two hours of a daylight-saving fall-back apart and in order, on every query path', async () => {
    const window = { field: 'at', operator: 'between' as const, value: ['2026-10-25T00:00:00Z', '2026-10-25T01:59:59Z'] };
    const expected = ['2026-10-25T02:00:00+02:00', '2026-10-25T02:00:00+01:00'];
    const query = { by: 'hour' as const, timezone: 'Europe/Paris', filters: [window] };
    const runs = [
      client.execute(Events, { ...query, measures: ['rows'] }),
      client.execute(Events, { ...query, measures: ['perRow'] }),
      client.execute(Events, { ...query, measures: ['running'] }),
      client.execute(Events, { ...query, measures: ['allRows'] }),
      client.execute(Events, { ...query, measures: ['rows'], calculations: [{ name: 'share', share: { measure: 'rows', of: [] } }] }),
    ];
    for (const result of await Promise.all(runs)) {
      expect(result.data.map((row: { period?: unknown }) => row.period)).toEqual(expected);
    }
  });

  it.each(['day', 'hour'] as const)('buckets a time column called period by %s', async by => {
    const Rollup = dataset('periodRollup', {
      source: `${table}_rollup`,
      timeKey: 'period',
      dimensions: { period: dimension.timestamp({ column: 'period' }) },
      measures: { rows: measure.count('period') },
    });
    const { data } = await client.execute(Rollup, { by, timezone: 'Europe/Paris', measures: ['rows'], limit: 100 });
    const periods = data.map(row => String(row.period));
    expect(data.reduce((total, row) => total + Number(row.rows), 0)).toBe(new Set(cases.map(item => item.instant)).size);
    expect(new Set(periods).size).toBe(periods.length);
    expect([...periods].sort((a, b) => Date.parse(a) - Date.parse(b))).toEqual(periods);
  });
});
