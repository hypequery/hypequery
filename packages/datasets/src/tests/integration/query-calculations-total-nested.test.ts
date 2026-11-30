/**
 * RFC 0026 `total` and RFC 0032 `nested` against ClickHouse, each checked
 * against brute-force SQL over the draft rows
 * (specs/security-protocol/drafts/query-calculations-v1/rows.json): plain
 * GROUP BY and uniqExact queries written by hand, never the planner's SQL.
 */

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../../clickhouse/src/index.js';
import { dataset } from '../../dataset.js';
import { dimension } from '../../field.js';
import { measure } from '../../measure.js';
import { createDatasetClient } from '../../executor.js';
import type { DatasetQuery } from '../../types.js';
import { TEST_CONNECTION_CONFIG, insertRows, runSql } from '../../../../../testing/clickhouse/harness.mjs';

const fixture = JSON.parse(readFileSync(new URL(
  '../../../../../specs/security-protocol/drafts/query-calculations-v1/rows.json', import.meta.url,
), 'utf8')) as { rows: Record<string, unknown>[]; range: [string, string] };

const table = 'hq_rfc0032_total_nested';
const db = createQueryBuilder({
  host: TEST_CONNECTION_CONFIG.host, username: TEST_CONNECTION_CONFIG.user,
  password: TEST_CONNECTION_CONFIG.password, database: TEST_CONNECTION_CONFIG.database,
});
const client = createDatasetClient({ queryBuilder: db });
const context = { runtime: { tenant: { id: 'a' } } };
const Orders = dataset('calcTotalNested', {
  source: table, timeKey: 'created_at', tenantKey: 'tenant',
  dimensions: {
    created_at: dimension.timestamp(), country: dimension.string(), channel: dimension.string(),
    user_id: dimension.string(), id: dimension.number(),
  },
  measures: {
    revenue: measure.sum('amount'), orders: measure.count('id'), users: measure.countDistinct('user_id'),
    avg_order: measure.avg('amount'),
  },
});
const range = [
  { field: 'created_at', operator: 'gte' as const, value: fixture.range[0] },
  { field: 'created_at', operator: 'lt' as const, value: fixture.range[1] },
];
const WHERE = `tenant = 'a' AND created_at >= '2026-01-01 00:00:00' AND created_at < '2026-05-01 00:00:00'`;

/** Rows from a hand-written statement. */
async function brute(sql: string): Promise<Record<string, unknown>[]> {
  const url = new URL('/', TEST_CONNECTION_CONFIG.host);
  url.searchParams.set('user', TEST_CONNECTION_CONFIG.user);
  url.searchParams.set('password', TEST_CONNECTION_CONFIG.password);
  url.searchParams.set('database', TEST_CONNECTION_CONFIG.database);
  const response = await fetch(url, { method: 'POST', body: `${sql} FORMAT JSONEachRow` });
  if (!response.ok) throw new Error(await response.text());
  return (await response.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
}

const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));
const month = (value: unknown) => String(value).slice(0, 7);
const country = (row: Record<string, unknown>) => String(row.country ?? '∅');
const execute = (query: DatasetQuery) => client.execute(Orders, query, context);

describe('RFC 0026 total and RFC 0032 nested against brute-force SQL', () => {
  beforeAll(async () => {
    await runSql(`DROP TABLE IF EXISTS ${table}`);
    await runSql(`CREATE TABLE ${table} (tenant String, id UInt32, created_at DateTime64(3, 'UTC'), country Nullable(String), `
      + 'channel String, user_id String, amount Float64) ENGINE = MergeTree ORDER BY (tenant, id)');
    await insertRows(table, fixture.rows);
  });
  afterAll(async () => { await runSql(`DROP TABLE IF EXISTS ${table}`); });

  it('total (additive): each country\'s revenue on every country × channel row, NULL country included', async () => {
    const result = await execute({
      dimensions: ['country', 'channel'], measures: ['revenue'], filters: range,
      calculations: [{ name: 'country_revenue', total: { measure: 'revenue', of: ['country'] } }],
    });
    const totals = await brute(`SELECT country, sum(amount) AS revenue FROM ${table} WHERE ${WHERE} GROUP BY country`);
    const want = new Map(totals.map(row => [country(row), num(row.revenue)]));
    expect(result.data.length).toBeGreaterThan(totals.length);
    for (const row of result.data) expect(num(row.country_revenue)).toBeCloseTo(want.get(country(row))!, 9);
    expect(result.data.some(row => row.country === null)).toBe(true);
    expect(result.meta.calculations).toEqual([
      { name: 'country_revenue', kind: 'total', calculation: 'country_revenue', measure: 'revenue', type: 'number' },
    ]);
  });

  it('total (countDistinct): re-aggregated, so it is not the sum of the rows', async () => {
    const result = await execute({
      dimensions: ['country', 'channel'], measures: ['users'], filters: range,
      calculations: [
        { name: 'country_users', total: { measure: 'users', of: ['country'] } },
        { name: 'all_users', total: { measure: 'users' } },
      ],
    });
    const totals = await brute(`SELECT country, uniqExact(user_id) AS users FROM ${table} WHERE ${WHERE} GROUP BY country`);
    const [{ users: all }] = await brute(`SELECT uniqExact(user_id) AS users FROM ${table} WHERE ${WHERE}`);
    const want = new Map(totals.map(row => [country(row), num(row.users)]));
    for (const row of result.data) {
      expect(num(row.country_users)).toBe(want.get(country(row)));
      expect(num(row.all_users)).toBe(num(all));
    }
    const summed = result.data.reduce((sum, row) => sum + num(row.users)!, 0);
    expect(summed).toBeGreaterThan(num(all)!);
  });

  it('total: each month\'s average order on every country row', async () => {
    const result = await execute({
      by: 'month', dimensions: ['country'], measures: ['avg_order'], filters: range,
      calculations: [{ name: 'month_avg', total: { measure: 'avg_order', of: ['period'] } }],
    });
    const totals = await brute(`SELECT toString(toStartOfMonth(created_at)) AS period, avg(amount) AS a FROM ${table} WHERE ${WHERE} GROUP BY period`);
    const want = new Map(totals.map(row => [month(row.period), num(row.a)]));
    expect(result.data.length).toBeGreaterThan(0);
    for (const row of result.data) expect(num(row.month_avg)).toBeCloseTo(want.get(month(row.period))!, 9);
  });

  it('nested avg: average per-user revenue by country', async () => {
    const result = await execute({
      dimensions: ['country'], measures: ['revenue'], filters: range,
      calculations: [{ name: 'avg_user_revenue', nested: { measure: 'revenue', grain: ['user_id'], then: 'avg' } }],
    });
    const expected = await brute(`SELECT country, avg(r) AS v FROM (SELECT country, user_id, sum(amount) AS r FROM ${table} `
      + `WHERE ${WHERE} GROUP BY country, user_id) GROUP BY country`);
    const want = new Map(expected.map(row => [country(row), num(row.v)]));
    expect(result.data).toHaveLength(expected.length);
    for (const row of result.data) expect(num(row.avg_user_revenue)).toBeCloseTo(want.get(country(row))!, 9);
    expect(result.data.some(row => row.country === null && row.avg_user_revenue !== null)).toBe(true);
  });

  it('nested max over countDistinct, per month: the busiest channel\'s users in each country', async () => {
    const result = await execute({
      by: 'month', dimensions: ['country'], measures: ['users'], filters: range,
      calculations: [{ name: 'peak_channel_users', nested: { measure: 'users', grain: ['channel'], then: 'max' } }],
    });
    const expected = await brute(`SELECT period, country, max(u) AS v FROM (SELECT toString(toStartOfMonth(created_at)) AS period, `
      + `country, channel, uniqExact(user_id) AS u FROM ${table} WHERE ${WHERE} GROUP BY period, country, channel) GROUP BY period, country`);
    const want = new Map(expected.map(row => [`${month(row.period)}|${country(row)}`, num(row.v)]));
    expect(result.data).toHaveLength(expected.length);
    for (const row of result.data) expect(num(row.peak_channel_users)).toBe(want.get(`${month(row.period)}|${country(row)}`));
  });

  it('nested sum over countDistinct counts a user once per channel, and min/avg without dimensions', async () => {
    const result = await execute({
      measures: ['users'], filters: range,
      calculations: [
        { name: 'user_channels', nested: { measure: 'users', grain: ['channel'], then: 'sum' } },
        { name: 'min_country_revenue', nested: { measure: 'revenue', grain: ['country'], then: 'min' } },
        { name: 'avg_country_channel_orders', nested: { measure: 'orders', grain: ['country', 'channel'], then: 'avg' } },
      ],
    });
    const [{ v: userChannels }] = await brute(`SELECT sum(u) AS v FROM (SELECT channel, uniqExact(user_id) AS u FROM ${table} WHERE ${WHERE} GROUP BY channel)`);
    const [{ v: minRevenue }] = await brute(`SELECT min(r) AS v FROM (SELECT country, sum(amount) AS r FROM ${table} WHERE ${WHERE} GROUP BY country)`);
    const [{ v: avgOrders }] = await brute(`SELECT avg(n) AS v FROM (SELECT country, channel, count(id) AS n FROM ${table} WHERE ${WHERE} GROUP BY country, channel)`);
    expect(result.data).toHaveLength(1);
    const [row] = result.data;
    expect(num(row.user_channels)).toBe(num(userChannels));
    expect(num(row.min_country_revenue)).toBeCloseTo(num(minRevenue)!, 9);
    expect(num(row.avg_country_channel_orders)).toBeCloseTo(num(avgOrders)!, 9);
  });

  it('nested over a filter calculation, with having on the nested value', async () => {
    const result = await execute({
      dimensions: ['country'], measures: ['revenue'], filters: range,
      calculations: [
        { name: 'web_revenue', filter: { measure: 'revenue', where: [{ field: 'channel', operator: 'eq', value: 'web' }] } },
        { name: 'avg_user_web', nested: { measure: 'web_revenue', grain: ['user_id'], then: 'avg' } },
      ],
      having: [{ measure: 'avg_user_web', operator: 'gt', value: 50 }],
    });
    const expected = await brute(`SELECT country, avg(r) AS v FROM (SELECT country, user_id, sumIf(amount, channel = 'web') AS r FROM ${table} `
      + `WHERE ${WHERE} GROUP BY country, user_id) GROUP BY country HAVING v > 50`);
    const want = new Map(expected.map(row => [country(row), num(row.v)]));
    expect(result.data.map(country).sort()).toEqual([...want.keys()].sort());
    for (const row of result.data) expect(num(row.avg_user_web)).toBeCloseTo(want.get(country(row))!, 9);
  });

  it('over a filled series, an empty period\'s count total and nested value are NULL, not 0', async () => {
    // The draft rows leave February empty; the server default join_use_nulls = 0 applies.
    const result = await execute({
      by: 'month', dimensions: ['country'], measures: ['orders'], filters: range, fill: true,
      calculations: [
        { name: 'month_orders', total: { measure: 'orders', of: ['period'] } },
        { name: 'avg_user_revenue', nested: { measure: 'revenue', grain: ['user_id'], then: 'avg' } },
      ],
    });
    const totals = await brute(`SELECT toString(toStartOfMonth(created_at)) AS period, count(id) AS n FROM ${table} WHERE ${WHERE} GROUP BY period`);
    const nested = await brute(`SELECT period, country, avg(r) AS v FROM (SELECT toString(toStartOfMonth(created_at)) AS period, country, user_id, `
      + `sum(amount) AS r FROM ${table} WHERE ${WHERE} GROUP BY period, country, user_id) GROUP BY period, country`);
    const wantTotal = new Map(totals.map(row => [month(row.period), num(row.n)]));
    const wantNested = new Map(nested.map(row => [`${month(row.period)}|${country(row)}`, num(row.v)]));
    const empty = result.data.filter(row => month(row.period) === '2026-02');
    expect(empty.length).toBeGreaterThan(0);
    for (const row of empty) {
      // The filled count itself is 0; its total and the nested value have no source rows.
      expect(num(row.orders)).toBe(0);
      expect(row.month_orders).toBeNull();
      expect(row.avg_user_revenue).toBeNull();
    }
    for (const row of result.data.filter(row => month(row.period) !== '2026-02')) {
      expect(num(row.month_orders)).toBe(wantTotal.get(month(row.period)));
      const key = `${month(row.period)}|${country(row)}`;
      if (wantNested.has(key)) expect(num(row.avg_user_revenue)).toBeCloseTo(wantNested.get(key)!, 9);
      else expect(row.avg_user_revenue).toBeNull();
    }
  });

  it('ignores another tenant\'s rows in both stages', async () => {
    const result = await execute({
      measures: ['revenue'],
      calculations: [{ name: 'max_user_revenue', nested: { measure: 'revenue', grain: ['user_id'], then: 'max' } }],
    });
    const [{ v }] = await brute(`SELECT max(r) AS v FROM (SELECT user_id, sum(amount) AS r FROM ${table} WHERE tenant = 'a' GROUP BY user_id)`);
    expect(num(result.data[0].max_user_revenue)).toBeCloseTo(num(v)!, 9);
  });
});
