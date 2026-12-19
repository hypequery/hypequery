/**
 * RFC 0034 nested and total measures against ClickHouse, each checked against
 * brute-force SQL written by hand over the same rows, never the planner's SQL.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../../clickhouse/src/index.js';
import { dataset } from '../../dataset.js';
import { belongsTo } from '../../relationships.js';
import { dimension } from '../../field.js';
import { measure } from '../../measure.js';
import { divide } from '../../formulas.js';
import { createDatasetClient } from '../../executor.js';
import type { DatasetQuery } from '../../types.js';
import { TEST_CONNECTION_CONFIG, insertRows, runSql } from '../../../../../testing/clickhouse/harness.mjs';

const table = 'hq_rfc0034_multi_stage';
const db = createQueryBuilder({
  host: TEST_CONNECTION_CONFIG.host, username: TEST_CONNECTION_CONFIG.user,
  password: TEST_CONNECTION_CONFIG.password, database: TEST_CONNECTION_CONFIG.database,
});
const client = createDatasetClient({ queryBuilder: db });
const context = { runtime: { tenant: { id: 'a' } } };

// Tenant a: the worked example in the RFC, plus a NULL product and a second month.
// Tenant b: rows that would change every answer if any stage read them.
const rows = [
  ['a', 'EU', 'P1', 'S1', '2026-01-05 10:00:00', 10, 'c1'],
  ['a', 'EU', 'P1', 'S2', '2026-01-05 11:00:00', 30, 'c2'],
  ['a', 'EU', 'P2', 'S3', '2026-01-06 09:00:00', 20, 'c1'],
  ['a', 'US', 'P1', 'S1', '2026-01-07 09:00:00', 5, 'c3'],
  ['a', 'US', 'P2', 'S3', '2026-01-07 12:00:00', 15, 'c3'],
  ['a', 'US', 'P2', 'S4', '2026-02-02 08:00:00', 25, 'c4'],
  ['a', 'US', null, 'S5', '2026-02-03 08:00:00', 7, 'c4'],
  ['a', 'APAC', 'P1', 'S6', '2026-01-09 08:00:00', 3, 'c5'],
  ['a', 'LATAM', 'P2', 'S7', '2026-01-10 08:00:00', 2, 'c6'],
  ['a', 'EU', 'P1', 'S1', '2026-02-10 08:00:00', 4, 'c1'],
  ['b', 'EU', 'P1', 'S1', '2026-01-05 10:00:00', 1000, 'c9'],
  ['b', 'US', 'P9', 'S9', '2026-01-08 10:00:00', 500, 'c9'],
].map(([tenant, region, product, sku, day, units, customer]) => ({ tenant, region, product, sku, day, units, customer }));

const regionTable = 'hq_rfc0034_regions';
const Regions = dataset('regions', {
  source: regionTable, tenantKey: 'tenant',
  dimensions: { code: dimension.string(), zone: dimension.string() },
  measures: { regions: measure.count('code') },
});

const Inventory = dataset('inventory', {
  source: table, timeKey: 'day', tenantKey: 'tenant',
  relationships: { regionInfo: belongsTo(() => Regions, { from: 'region', to: 'code' }) },
  dimensions: {
    day: dimension.timestamp(), region: dimension.string(), product: dimension.string(),
    sku: dimension.string(), customer: dimension.string(),
  },
  measures: {
    units: measure.sum('units'),
    lines: measure.count('sku'),
    customers: measure.countDistinct('customer'),
    peakSkuUnits: measure.nested('units', { grain: ['sku'], then: 'max' }),
    avgProductPeak: measure.nested('peakSkuUnits', { grain: ['product'], then: 'avg' }),
    productUnits: measure.total('units', { keep: ['product'] }),
    unitsAllSkus: measure.total('units', { exclude: ['sku'] }),
    grandUnits: measure.total('units', { keep: [] }),
    allRegionsUnits: measure.total('units', { exclude: ['region'], removeFilters: true }),
    regionShareOfAll: measure.derived({ uses: { units: 'units', all: 'allRegionsUnits' }, formula: ({ units, all }) => divide(units, all) }),
    productUnitsUnfiltered: measure.total('units', { keep: ['product'], removeFilters: true }),
    regionPeak: measure.nested('units', { grain: ['region'], then: 'max' }),
    allProductsUnits: measure.total('units', { exclude: ['product'], removeFilters: true }),
    everythingUnits: measure.total('allProductsUnits', { exclude: ['region'], removeFilters: true }),
    productShare: measure.derived({ uses: { units: 'units', total: 'productUnits' }, formula: ({ units, total }) => divide(units, total) }),
    avgCustomersPerProduct: measure.nested('customers', { grain: ['product'], then: 'avg' }),
    sumCustomersPerProduct: measure.nested('customers', { grain: ['product'], then: 'sum' }),
    avgDailyUnits: measure.nested('units', { timeGrain: 'day', then: 'avg' }),
    calendarDailyUnits: measure.nested('units', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' }),
    calendarDailyMin: measure.nested('units', { timeGrain: 'day', fillTimeGrain: true, then: 'min' }),
    regionCalendarDaily: measure.nested('units', { grain: ['region'], timeGrain: 'day', fillTimeGrain: true, then: 'avg' }),
    weeklyPeak: measure.nested('units', { timeGrain: 'week', then: 'max' }),
    unitsPerLine: measure.derived({ uses: { units: 'units', lines: 'lines' }, formula: ({ units, lines }) => divide(units, lines) }),
    avgUnitsPerLineBySku: measure.nested('unitsPerLine', { grain: ['sku'], then: 'avg' }),
  },
});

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
const key = (row: Record<string, unknown>, fields: readonly string[]) => fields.map(field => String(row[field] ?? '∅')).join('|');
const execute = (query: DatasetQuery) => client.execute(Inventory, query, context);
const A = `tenant = 'a'`;

/** Compare one measure column of the result with brute-force rows keyed the same way. */
async function expectMatches(query: DatasetQuery, measureName: string, sql: string, fields: readonly string[] = query.dimensions ?? []) {
  const [result, want] = await Promise.all([execute(query), brute(sql)]);
  const expected = new Map(want.map(row => [key(row, fields), num(row.value)]));
  expect(result.data.length).toBe(want.length);
  for (const row of result.data) {
    const value = expected.get(key(row as Record<string, unknown>, fields));
    expect(value, key(row as Record<string, unknown>, fields)).not.toBeUndefined();
    if (value === null) expect(num((row as Record<string, unknown>)[measureName])).toBeNull();
    else expect(num((row as Record<string, unknown>)[measureName])).toBeCloseTo(value!, 9);
  }
}

describe('RFC 0034 multi-stage measures against brute-force SQL', () => {
  beforeAll(async () => {
    await runSql(`DROP TABLE IF EXISTS ${table}`);
    await runSql(`CREATE TABLE ${table} (tenant String, region String, product Nullable(String), sku String, `
      + `day DateTime64(3, 'UTC'), units Float64, customer String) ENGINE = MergeTree ORDER BY (tenant, sku)`);
    await insertRows(table, rows);
    await runSql(`DROP TABLE IF EXISTS ${regionTable}`);
    await runSql(`CREATE TABLE ${regionTable} (tenant String, code String, zone String) ENGINE = MergeTree ORDER BY (tenant, code)`);
    await insertRows(regionTable, ['a', 'b'].flatMap(tenant => [
      { tenant, code: 'EU', zone: 'Europe' }, { tenant, code: 'US', zone: 'Americas' },
      { tenant, code: 'APAC', zone: 'Asia' }, { tenant, code: 'LATAM', zone: 'Americas' },
    ]));
  });
  afterAll(async () => {
    await runSql(`DROP TABLE IF EXISTS ${table}`);
    await runSql(`DROP TABLE IF EXISTS ${regionTable}`);
  });

  it('nested: the busiest SKU\'s units in each region', async () => {
    await expectMatches({ dimensions: ['region'], measures: ['peakSkuUnits'] }, 'peakSkuUnits',
      `SELECT region, max(u) AS value FROM (SELECT region, sku, sum(units) AS u FROM ${table} WHERE ${A} GROUP BY region, sku) GROUP BY region`);
  });

  it('chains: max per SKU, then average over products, by region and overall', async () => {
    const sql = (outer: string) => `SELECT ${outer ? `${outer}, ` : ''}avg(p) AS value FROM (`
      + `SELECT ${outer ? `${outer}, ` : ''}product, max(u) AS p FROM (`
      + `SELECT ${outer ? `${outer}, ` : ''}product, sku, sum(units) AS u FROM ${table} WHERE ${A} GROUP BY ${outer ? `${outer}, ` : ''}product, sku`
      + `) GROUP BY ${outer ? `${outer}, ` : ''}product)${outer ? ` GROUP BY ${outer}` : ''}`;
    await expectMatches({ dimensions: ['region'], measures: ['avgProductPeak'] }, 'avgProductPeak', sql('region'));
    await expectMatches({ measures: ['avgProductPeak'] }, 'avgProductPeak', sql(''));
  });

  it('a grain the query already groups by leaves the measure unchanged', async () => {
    const result = await execute({ dimensions: ['sku'], measures: ['units', 'peakSkuUnits'] });
    for (const row of result.data) expect(num(row.peakSkuUnits)).toBeCloseTo(num(row.units)!, 9);
  });

  it('total keep: each product\'s units on every region × product row, a NULL product included', async () => {
    await expectMatches({ dimensions: ['region', 'product'], measures: ['productUnits'] }, 'productUnits',
      `SELECT g.region AS region, g.product AS product, t.value AS value FROM (SELECT DISTINCT region, product FROM ${table} WHERE ${A}) AS g `
      + `LEFT JOIN (SELECT product, sum(units) AS value FROM ${table} WHERE ${A} GROUP BY product) AS t ON isNotDistinctFrom(g.product, t.product)`);
    // A total per product means nothing without product in the query, so it is refused;
    // keep: [] is the grand total on every row.
    await expect(Promise.resolve().then(() => execute({ dimensions: ['region'], measures: ['productUnits'] })))
      .rejects.toThrow(/must group by product/);
    const byRegion = await execute({ dimensions: ['region'], measures: ['grandUnits'] });
    const [{ value: grand }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A}`);
    for (const row of byRegion.data) expect(num(row.grandUnits)).toBeCloseTo(num(grand)!, 9);
  });

  it('a relationship dimension: keep drops it, exclude keeps it', async () => {
    const [{ value: grand }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A}`);
    const byZone = await execute({ dimensions: ['regionInfo.zone'], measures: ['units', 'grandUnits'] });
    expect(byZone.data).toHaveLength(3);
    for (const row of byZone.data) {
      expect(num(row.grandUnits)).toBeCloseTo(num(grand)!, 9);
      expect(num(row.units)).toBeLessThan(num(grand)!);
    }
    const bySku = await execute({ dimensions: ['regionInfo.zone', 'sku'], measures: ['unitsAllSkus'] });
    const zones = await brute(`SELECT multiIf(region = 'EU', 'Europe', region = 'APAC', 'Asia', 'Americas') AS zone, sum(units) AS value FROM ${table} WHERE ${A} GROUP BY zone`);
    const want = new Map(zones.map(row => [row.zone, num(row.value)]));
    for (const row of bySku.data) expect(num(row.unitsAllSkus)).toBeCloseTo(want.get(row['regionInfo.zone'] as string)!, 9);
  });

  it('total exclude: the measure without the SKU on every SKU row', async () => {
    await expectMatches({ dimensions: ['product', 'sku'], measures: ['unitsAllSkus'] }, 'unitsAllSkus',
      `SELECT g.product AS product, g.sku AS sku, t.value AS value FROM (SELECT DISTINCT product, sku FROM ${table} WHERE ${A}) AS g `
      + `LEFT JOIN (SELECT product, sum(units) AS value FROM ${table} WHERE ${A} GROUP BY product) AS t ON isNotDistinctFrom(g.product, t.product)`);
  });

  it('a derived measure over a total, and a nested measure over a derived one', async () => {
    const shares = await execute({ dimensions: ['region', 'product'], measures: ['units', 'productUnits', 'productShare'] });
    for (const row of shares.data) expect(num(row.productShare)).toBeCloseTo(num(row.units)! / num(row.productUnits)!, 9);
    await expectMatches({ dimensions: ['region'], measures: ['avgUnitsPerLineBySku'] }, 'avgUnitsPerLineBySku',
      `SELECT region, avg(r) AS value FROM (SELECT region, sku, sum(units) / count(sku) AS r FROM ${table} WHERE ${A} GROUP BY region, sku) GROUP BY region`);
  });

  it('reduces non-additive inputs per group: distinct customers per product', async () => {
    const sql = (then: string) => `SELECT region, ${then}(c) AS value FROM (SELECT region, product, uniqExact(customer) AS c FROM ${table} WHERE ${A} GROUP BY region, product) GROUP BY region`;
    await expectMatches({ dimensions: ['region'], measures: ['avgCustomersPerProduct'] }, 'avgCustomersPerProduct', sql('avg'));
    await expectMatches({ dimensions: ['region'], measures: ['sumCustomersPerProduct'] }, 'sumCustomersPerProduct', sql('sum'));
  });

  it('a time grain: average daily units per month, in the query time zone', async () => {
    await expectMatches({ measures: ['avgDailyUnits'], by: 'month' }, 'avgDailyUnits',
      `SELECT toStartOfMonth(d) AS period, avg(u) AS value FROM (SELECT toStartOfDay(day) AS d, sum(units) AS u FROM ${table} WHERE ${A} GROUP BY d) GROUP BY period`,
      ['period']);
  });

  it('applies filters to every stage, then having, order and limit to the result', async () => {
    const result = await execute({
      dimensions: ['region'], measures: ['avgProductPeak'],
      filters: [{ field: 'sku', operator: 'neq', value: 'S2' }],
      having: [{ measure: 'avgProductPeak', operator: 'gt', value: 0 }],
      orderBy: [{ field: 'avgProductPeak', direction: 'desc' }], limit: 1,
    });
    const want = await brute(`SELECT region, avg(p) AS value FROM (SELECT region, product, max(u) AS p FROM (SELECT region, product, sku, sum(units) AS u FROM ${table} `
      + `WHERE ${A} AND sku != 'S2' GROUP BY region, product, sku) GROUP BY region, product) GROUP BY region ORDER BY value DESC LIMIT 1`);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]!.region).toBe(want[0]!.region);
    expect(num(result.data[0]!.avgProductPeak)).toBeCloseTo(num(want[0]!.value)!, 9);
  });

  describe('removeFilters', () => {
    const eu = [{ field: 'region', operator: 'eq' as const, value: 'EU' }];

    it('ignores a caller filter on a dimension the total drops', async () => {
      const result = await execute({ dimensions: ['region'], measures: ['units', 'allRegionsUnits', 'regionShareOfAll'], filters: eu });
      const [{ value: all }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A}`);
      const [{ value: euUnits }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A} AND region = 'EU'`);
      expect(result.data).toHaveLength(1);
      expect(num(result.data[0]!.allRegionsUnits)).toBeCloseTo(num(all)!, 9);
      expect(num(result.data[0]!.regionShareOfAll)).toBeCloseTo(num(euUnits)! / num(all)!, 9);
    });

    it('keeps a caller filter on a kept dimension', async () => {
      // keep: [product] drops region, so the region filter goes; the product filter stays.
      const result = await execute({
        dimensions: ['product'], measures: ['productUnitsUnfiltered'],
        filters: [...eu, { field: 'product', operator: 'eq', value: 'P1' }],
      });
      const [{ value: p1 }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A} AND product = 'P1'`);
      expect(result.data).toHaveLength(1);
      expect(num(result.data[0]!.productUnitsUnfiltered)).toBeCloseTo(num(p1)!, 9);
    });

    it('never restores a filter an outer total removed', async () => {
      const result = await execute({
        dimensions: ['region', 'product'], measures: ['everythingUnits'],
        filters: [...eu, { field: 'product', operator: 'eq', value: 'P1' }],
      });
      const [{ value: all }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A}`);
      expect(result.data).toHaveLength(1);
      expect(num(result.data[0]!.everythingUnits)).toBeCloseTo(num(all)!, 9);
    });

    it('still applies the tenant scope', async () => {
      const result = await client.execute(Inventory, { dimensions: ['region'], measures: ['allRegionsUnits'], filters: eu }, { runtime: { tenant: { id: 'b' } } });
      expect(num(result.data[0]!.allRegionsUnits)).toBe(1500);
    });

    it('still applies an enforced constraint on the same field', async () => {
      const result = await client.execute(Inventory, { dimensions: ['region'], measures: ['allRegionsUnits'] },
        { runtime: { tenant: { id: 'a' }, constraints: [{ field: 'region', operator: 'eq', value: 'EU' }] } });
      const [{ value: euUnits }] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A} AND region = 'EU'`);
      expect(result.data).toHaveLength(1);
      expect(num(result.data[0]!.allRegionsUnits)).toBeCloseTo(num(euUnits)!, 9);
    });

    it('ignores the filter in every period of a time series', async () => {
      const result = await execute({
        dimensions: ['region'], measures: ['allRegionsUnits'], by: 'month', fill: true,
        filters: [...eu, { field: 'day', operator: 'gte', value: '2026-01-01T00:00:00Z' }, { field: 'day', operator: 'lt', value: '2026-03-01T00:00:00Z' }],
      });
      const months = await brute(`SELECT toStartOfMonth(day) AS period, sum(units) AS value FROM ${table} WHERE ${A} GROUP BY period ORDER BY period`);
      expect(result.data.map(row => num(row.allRegionsUnits))).toEqual(months.map(row => num(row.value)));
    });
  });

  it('groups the remainder of `other` as one group, as query-level nested does', async () => {
    const result = await execute({
      dimensions: ['region'], measures: ['units', 'regionPeak'],
      other: { dimension: 'region', n: 1, measure: 'units', label: 'Other' },
      calculations: [{ name: 'query_peak', nested: { measure: 'units', grain: ['region'], then: 'max' } }],
    });
    expect(result.data.map(row => row.region).sort()).toEqual(['EU', 'Other']);
    for (const row of result.data) {
      expect(num(row.regionPeak)).toBeCloseTo(num(row.units)!, 9);
      expect(num(row.regionPeak)).toBeCloseTo(num(row.query_peak)!, 9);
    }
  });

  it('never reads another tenant\'s rows in any stage', async () => {
    const result = await execute({ measures: ['avgProductPeak', 'grandUnits'] });
    const scoped = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A}`);
    const everyone = await brute(`SELECT sum(units) AS value FROM ${table}`);
    expect(num(result.data[0]!.grandUnits)).toBeCloseTo(num(scoped[0]!.value)!, 9);
    expect(num(result.data[0]!.grandUnits)).not.toBeCloseTo(num(everyone[0]!.value)!, 9);
    const other = await client.execute(Inventory, { measures: ['grandUnits'] }, { runtime: { tenant: { id: 'b' } } });
    expect(num(other.data[0]!.grandUnits)).toBe(1500);
  });

  describe('over time', () => {
    const janFeb = [
      { field: 'day', operator: 'gte' as const, value: '2026-01-01T00:00:00Z' },
      { field: 'day', operator: 'lt' as const, value: '2026-03-01T00:00:00Z' },
    ];
    const peakSql = (where: string) => `SELECT max(u) AS value FROM (SELECT sku, sum(units) AS u FROM ${table} WHERE ${A} AND ${where} GROUP BY sku)`;
    const JAN = `day >= '2026-01-01' AND day < '2026-02-01'`;
    const FEB = `day >= '2026-02-01' AND day < '2026-03-01'`;

    it('a filled time grain divides by the calendar\'s buckets', async () => {
      const byMonth = await execute({ measures: ['calendarDailyUnits', 'calendarDailyMin'], by: 'month', filters: janFeb });
      const [jan] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A} AND ${JAN}`);
      const [feb] = await brute(`SELECT sum(units) AS value FROM ${table} WHERE ${A} AND ${FEB}`);
      expect(byMonth.data.map(row => num(row.calendarDailyUnits))).toEqual([num(jan!.value)! / 31, num(feb!.value)! / 28]);
      // Days without rows count as 0, so the smallest day is 0.
      expect(byMonth.data.map(row => num(row.calendarDailyMin))).toEqual([0, 0]);
      const overall = await execute({ measures: ['calendarDailyUnits'], filters: janFeb });
      expect(num(overall.data[0]!.calendarDailyUnits)).toBeCloseTo((num(jan!.value)! + num(feb!.value)!) / 59, 9);
      // With a grain, every region × day of the range counts.
      const regions = await execute({ measures: ['regionCalendarDaily'], filters: janFeb });
      const [{ value: regionCount }] = await brute(`SELECT uniqExact(region) AS value FROM ${table} WHERE ${A} AND day < '2026-03-01'`);
      expect(num(regions.data[0]!.regionCalendarDaily)).toBeCloseTo((num(jan!.value)! + num(feb!.value)!) / (59 * num(regionCount)!), 9);
    });

    it('compare and shift re-evaluate every stage in the earlier period', async () => {
      const result = await execute({
        measures: ['peakSkuUnits'], by: 'month', filters: janFeb,
        calculations: [{ name: 'vs', compare: { to: 'previousPeriod', measures: ['peakSkuUnits'] } }],
      });
      const [jan] = await brute(peakSql(JAN));
      const [feb] = await brute(peakSql(FEB));
      expect(result.data.map(row => num(row.peakSkuUnits))).toEqual([num(jan!.value), num(feb!.value)]);
      expect(num(result.data[1]!.peakSkuUnits_previous)).toBe(num(jan!.value));
    });

    it('a trailing window re-evaluates every stage over the window\'s rows', async () => {
      const result = await execute({
        measures: ['avgProductPeak'], by: 'month', filters: janFeb,
        calculations: [{ name: 'peak2m', window: { measure: 'avgProductPeak', trailing: { amount: 2, unit: 'month' } } }],
      });
      const [both] = await brute(`SELECT avg(p) AS value FROM (SELECT product, max(u) AS p FROM (SELECT product, sku, sum(units) AS u FROM ${table} `
        + `WHERE ${A} AND day < '2026-03-01' GROUP BY product, sku) GROUP BY product)`);
      expect(num(result.data[1]!.peak2m)).toBeCloseTo(num(both!.value)!, 9);
    });

    it('a filled series keeps each bucket\'s value and reports an empty one as NULL', async () => {
      const filled = await execute({ measures: ['avgProductPeak'], by: 'month', fill: true, filters: [
        { field: 'day', operator: 'gte', value: '2026-01-01T00:00:00Z' },
        { field: 'day', operator: 'lt', value: '2026-04-01T00:00:00Z' },
      ] });
      const plain = await execute({ measures: ['avgProductPeak'], by: 'month', filters: janFeb });
      expect(filled.data.map(row => num(row.avgProductPeak))).toEqual([...plain.data.map(row => num(row.avgProductPeak)), null]);
    });
  });

  describe('with query calculations', () => {
    it('share, rank and a query-level nested calculation read them like any measure', async () => {
      const result = await execute({
        dimensions: ['region'], measures: ['peakSkuUnits', 'avgProductPeak'],
        calculations: [
          { name: 'peak_share', share: { measure: 'avgProductPeak' } },
          { name: 'peak_rank', rank: { measure: 'peakSkuUnits' } },
          { name: 'avg_peak_again', nested: { measure: 'peakSkuUnits', grain: ['product'], then: 'avg' } },
        ],
      });
      const overall = await execute({ measures: ['avgProductPeak'] });
      for (const row of result.data) {
        expect(num(row.peak_share)).toBeCloseTo(num(row.avgProductPeak)! / num(overall.data[0]!.avgProductPeak)!, 9);
        expect(num(row.avg_peak_again)).toBeCloseTo(num(row.avgProductPeak)!, 9);
      }
      expect(result.data.map(row => num(row.peak_rank)).sort()).toEqual([1, 2, 3, 4]);
    });

    it('refuses what has no exact form', async () => {
      const refusal = async (query: DatasetQuery) => {
        try { await execute(query); } catch (error) { return (error as Error).message; }
        return 'accepted';
      };
      expect(await refusal({
        measures: ['peakSkuUnits'], by: 'month', filters: [
          { field: 'day', operator: 'gte', value: '2026-01-01T00:00:00Z' },
          { field: 'day', operator: 'lt', value: '2026-03-01T00:00:00Z' },
        ],
        calculations: [{ name: 'running', window: { measure: 'peakSkuUnits', cumulative: true } }],
      })).toMatch(/cumulative window/);
      expect(await refusal({ measures: ['weeklyPeak'], by: 'month' })).toMatch(/week inside month/);
      expect(await refusal({ measures: ['calendarDailyUnits'] })).toMatch(/bounded time range/);
      expect(await refusal({
        dimensions: ['region'], measures: ['units'], other: { dimension: 'region', n: 1, measure: 'peakSkuUnits' },
      })).toMatch(/nested or total measure/);
    });
  });
});
