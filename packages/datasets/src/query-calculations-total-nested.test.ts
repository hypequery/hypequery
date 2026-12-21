/**
 * RFC 0026 `total` and RFC 0032 `nested` in the dataset client: rows at
 * product × SKU × location grain, with measures asked for at a coarser grain.
 */

import { describe, expect, it } from 'vitest';
import { belongsTo, dataset, dimension, measure } from './index.js';
import { createDatasetClient } from './executor.js';
import { createQueryBuilder } from '../../clickhouse/src/index.js';
import type { DatasetQuery } from './types.js';
import { clickhouseDatasetSqlDialect } from './utils/clickhouse-dataset-sql-dialect.js';
import { defineDatasetSqlDialectRules } from './utils/dataset-sql-dialect.js';
import { createRenderingBuilderFactory } from './tests/support/sql-equality-harness.js';
import { calculationColumns } from './utils/query-calculation-outputs.js';

const Regions = dataset('regions', {
  source: 'regions',
  dimensions: { code: dimension.string(), manager: dimension.string() },
  measures: {},
});

const Stock = dataset('stock', {
  source: 'stock',
  tenantKey: 'tenant_id',
  timeKey: 'day',
  dimensions: {
    product: dimension.string(),
    sku: dimension.string(),
    location: dimension.string(),
    region: dimension.string(),
    regionCode: dimension.string({ column: 'region_code' }),
    customerId: dimension.string({ column: 'customer_id' }),
    day: dimension.timestamp(),
    units: dimension.number(),
    cost: dimension.number({ groupable: false }),
  },
  measures: {
    units: measure.sum('units'),
    rows: measure.count('sku'),
    customers: measure.countDistinct('customerId'),
    avgUnits: measure.avg('units'),
    peak: measure.max('units'),
    unitsRunning: measure.cumulative('units'),
  },
  relationships: {
    regionInfo: belongsTo(() => Regions, { from: 'region_code', to: 'code' }),
  },
  limits: { maxDimensions: 4 },
});

const TENANT = { runtime: { tenant: { id: 't1' } } } as const;
const RANGE = [{ field: 'day', operator: 'between' as const, value: ['2026-01-01', '2026-04-01'] }];

function recordingClient() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = createQueryBuilder({
    adapter: {
      name: 'recording',
      async query<T>(sql: string, params: unknown[] = []) {
        calls.push({ sql, params });
        return [] as T[];
      },
    },
  });
  return { calls, client: createDatasetClient({ queryBuilder: db }) };
}

const sqlOf = (query: DatasetQuery) => recordingClient().client.toSQL(Stock, query, TENANT);
const errors = (query: DatasetQuery) => recordingClient().client.validate(Stock, query, TENANT).errors;

describe('RFC 0026 total: the measure at a coarser grain on every row', () => {
  it('repeats an additive total as a window sum over the grouped rows', () => {
    expect(sqlOf({
      dimensions: ['product', 'sku', 'location'], measures: ['units'],
      calculations: [{ name: 'product_units', total: { measure: 'units', of: ['product'] } }],
    })).toMatchInlineSnapshot(`"SELECT \`product\`, \`sku\`, \`location\`, \`units\`, \`_hq_calc_0\` AS \`product_units\` FROM (SELECT \`_hq_calc\`.*, sum(\`_hq_calc\`.\`units\`) OVER (PARTITION BY \`_hq_calc\`.\`product\`) AS \`_hq_calc_0\` FROM (WITH base AS (SELECT stock.product AS \`product\`, stock.sku AS \`sku\`, stock.location AS \`location\`, SUM(stock.units) AS \`units\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`product\`, \`sku\`, \`location\`) SELECT \`product\`, \`sku\`, \`location\`, \`units\` FROM base) AS \`_hq_calc\`) AS \`_hq_calc_windowed\`"`);
  });

  it('re-aggregates a non-additive total from source rows and joins it NULL-safely', () => {
    expect(sqlOf({
      dimensions: ['product', 'sku'], measures: ['customers'],
      calculations: [{ name: 'product_customers', total: { measure: 'customers', of: ['product'] } }],
    })).toMatchInlineSnapshot(`"SELECT \`product\`, \`sku\`, \`customers\`, \`_hq_calc_0\` AS \`product_customers\` FROM (SELECT \`_hq_calc\`.*, \`_hq_total__hq_calc_0\`.\`_hq_total\` AS \`_hq_calc_0\` FROM (WITH base AS (SELECT stock.product AS \`product\`, stock.sku AS \`sku\`, COUNT(DISTINCT stock.customer_id) AS \`customers\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`product\`, \`sku\`) SELECT \`product\`, \`sku\`, \`customers\` FROM base) AS \`_hq_calc\` LEFT JOIN (SELECT \`product\` AS \`_hq_key_0\`, toNullable(\`customers\`) AS \`_hq_total\` FROM (WITH base AS (SELECT stock.product AS \`product\`, COUNT(DISTINCT stock.customer_id) AS \`customers\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`product\`) SELECT \`product\`, \`customers\` FROM base) AS \`_hq_share_source\`) AS \`_hq_total__hq_calc_0\` ON isNotDistinctFrom(\`_hq_calc\`.\`product\`, \`_hq_total__hq_calc_0\`.\`_hq_key_0\`)) AS \`_hq_calc_windowed\`"`);
  });

  it('cross joins a grand total, with the query\'s filters and tenancy in the denominator', async () => {
    const { client, calls } = recordingClient();
    const query: DatasetQuery = {
      dimensions: ['product'], measures: ['customers'],
      filters: [{ field: 'region', operator: 'eq', value: 'EU' }],
      calculations: [{ name: 'all_customers', total: { measure: 'customers' } }],
    };
    const sql = client.toSQL(Stock, query, TENANT);
    expect(sql).toContain('CROSS JOIN (SELECT toNullable(`customers`) AS `_hq_total` FROM (');
    await client.execute(Stock, query, TENANT);
    // Tenant and filter bind once in the query and once in the denominator.
    expect(calls[0].params).toEqual(['t1', 'EU', 't1', 'EU']);
  });

  it('keeps the period with by, and joins the denominator on it', () => {
    const sql = sqlOf({
      by: 'month', dimensions: ['product'], measures: ['avgUnits'], filters: RANGE,
      calculations: [{ name: 'month_avg', total: { measure: 'avgUnits', of: ['period'] } }],
    });
    expect(sql).toContain('ON isNotDistinctFrom(`_hq_calc`.`period`, `_hq_total__hq_calc_0`.`_hq_key_0`)');
  });

  it('joins a per-period count total over a filled series, so an empty period is NULL rather than 0', () => {
    const filled = (measure: string, of: string[], fill = true) => sqlOf({
      by: 'month', dimensions: ['product'], measures: [measure], filters: RANGE, ...(fill ? { fill: true } : {}),
      calculations: [{ name: 't', total: { measure, of } }],
    });
    // A filled count is 0 in an empty period; the joined total has no row there.
    expect(filled('rows', ['period'])).toContain(
      'LEFT JOIN (SELECT `period` AS `_hq_key_0`, toNullable(`rows`) AS `_hq_total` FROM (',
    );
    // Without fill, over a sum (NULL when filled), or kept across periods, the window sum is exact.
    expect(filled('rows', ['period'], false)).toContain('sum(`_hq_calc`.`rows`) OVER (PARTITION BY `_hq_calc`.`period`)');
    expect(filled('units', ['period'])).toContain('sum(`_hq_calc`.`units`) OVER (PARTITION BY `_hq_calc`.`period`)');
    expect(filled('rows', ['product'])).toContain('sum(`_hq_calc`.`rows`) OVER (PARTITION BY `_hq_calc`.`product`)');
  });

  it('totals a filter calculation additively', () => {
    const sql = sqlOf({
      dimensions: ['product', 'location'], measures: ['units'],
      calculations: [
        { name: 'north_units', filter: { measure: 'units', where: [{ field: 'region', operator: 'eq', value: 'north' }] } },
        { name: 'product_north', total: { measure: 'north_units', of: ['product'] } },
      ],
    });
    expect(sql).toContain('sum(`_hq_calc`.`_hq_calc_0`) OVER (PARTITION BY `_hq_calc`.`product`) AS `_hq_calc_1`');
  });

  it('applies having, order and the page after the total is computed', () => {
    const sql = sqlOf({
      dimensions: ['product', 'sku'], measures: ['units'],
      calculations: [{ name: 'product_units', total: { measure: 'units', of: ['product'] } }],
      having: [{ measure: 'product_units', operator: 'gt', value: 100 }],
      orderBy: [{ field: 'product_units', direction: 'desc' }],
      limit: 10,
    });
    expect(sql).toMatch(/OVER \(PARTITION BY `_hq_calc`\.`product`\) AS `_hq_calc_0` FROM \(.+\) AS `_hq_calc`\) AS `_hq_calc_windowed` WHERE `_hq_calc_0` > \? ORDER BY `_hq_calc_0` DESC LIMIT 10$/);
  });

  it.each([
    ['a total of an unknown measure', { dimensions: ['product'], measures: ['nope'], calculations: [{ name: 't', total: { measure: 'nope' } }] }, /reads unknown measure "nope"/],
    ['a total over an unselected dimension', { dimensions: ['product'], measures: ['units'], calculations: [{ name: 't', total: { measure: 'units', of: ['sku'] } }] }, /calculations\[0\]\.total\.of\[0\]/],
    ['a total of an unselected measure', { dimensions: ['product'], measures: ['units'], calculations: [{ name: 't', total: { measure: 'customers' } }] }, /calculations\[0\]\.total\.measure/],
    ['a non-additive total of a time measure', { by: 'month', measures: ['units'], filters: RANGE, calculations: [{ name: 'mom', compare: { to: 'previousPeriod', measures: ['units'] } }, { name: 't', total: { measure: 'units_change_pct' } }] }, /cannot total "units_change_pct": it is not additive and depends on a shift or window/],
    ['a share of a total', { dimensions: ['product'], measures: ['units'], calculations: [{ name: 't', total: { measure: 'units' } }, { name: 's', share: { measure: 't' } }] }, /calculations\[1\]\.share\.measure/],
  ] as const)('refuses %s', (_name, query, message) => {
    expect(errors(query as DatasetQuery).join('\n')).toMatch(message);
  });
});

describe('RFC 0032 nested: a measure per dimensions ∪ grain, aggregated per dimensions', () => {
  it('averages per-product units by region', async () => {
    const { client, calls } = recordingClient();
    const query: DatasetQuery = {
      dimensions: ['region'], measures: ['units'],
      calculations: [{ name: 'avg_product_units', nested: { measure: 'units', grain: ['product'], then: 'avg' } }],
    };
    expect(client.toSQL(Stock, query, TENANT)).toMatchInlineSnapshot(`"SELECT \`region\`, \`units\`, \`_hq_calc_0\` AS \`avg_product_units\` FROM (SELECT \`_hq_calc\`.*, \`_hq_nested__hq_calc_0\`.\`_hq_total\` AS \`_hq_calc_0\` FROM (WITH base AS (SELECT stock.region AS \`region\`, SUM(stock.units) AS \`units\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`region\`) SELECT \`region\`, \`units\` FROM base) AS \`_hq_calc\` LEFT JOIN (SELECT \`region\` AS \`_hq_key_0\`, toNullable(avg(\`units\`)) AS \`_hq_total\` FROM (WITH base AS (SELECT stock.region AS \`region\`, stock.product AS \`product\`, SUM(stock.units) AS \`units\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`region\`, \`product\`) SELECT \`region\`, \`product\`, \`units\` FROM base) AS \`_hq_nested_source\` GROUP BY \`region\`) AS \`_hq_nested__hq_calc_0\` ON isNotDistinctFrom(\`_hq_calc\`.\`region\`, \`_hq_nested__hq_calc_0\`.\`_hq_key_0\`)) AS \`_hq_calc_windowed\`"`);
    const result = await client.execute(Stock, query, TENANT);
    // The inner stage is scoped to the tenant as the query is.
    expect(calls[0].params).toEqual(['t1', 't1']);
    expect(result.meta.calculations).toEqual([
      { name: 'avg_product_units', kind: 'nested', calculation: 'avg_product_units', measure: 'units', type: 'number' },
    ]);
  });

  it('cross joins the one outer value when the query selects no dimension', () => {
    expect(sqlOf({
      measures: ['units'],
      calculations: [{ name: 'max_sku_units', nested: { measure: 'units', grain: ['product', 'sku'], then: 'max' } }],
    })).toMatchInlineSnapshot(`"SELECT \`units\`, \`_hq_calc_0\` AS \`max_sku_units\` FROM (SELECT \`_hq_calc\`.*, \`_hq_nested__hq_calc_0\`.\`_hq_total\` AS \`_hq_calc_0\` FROM (WITH base AS (SELECT SUM(stock.units) AS \`units\` FROM stock WHERE stock.tenant_id = ?) SELECT \`units\` FROM base) AS \`_hq_calc\` CROSS JOIN (SELECT toNullable(max(\`units\`)) AS \`_hq_total\` FROM (WITH base AS (SELECT stock.product AS \`product\`, stock.sku AS \`sku\`, SUM(stock.units) AS \`units\` FROM stock WHERE stock.tenant_id = ? GROUP BY \`product\`, \`sku\`) SELECT \`product\`, \`sku\`, \`units\` FROM base) AS \`_hq_nested_source\`) AS \`_hq_nested__hq_calc_0\`) AS \`_hq_calc_windowed\`"`);
  });

  it('keeps the period in both stages with by', () => {
    const sql = sqlOf({
      by: 'month', dimensions: ['region'], measures: ['units'], filters: RANGE,
      calculations: [{ name: 'avg_location_units', nested: { measure: 'units', grain: ['location'], then: 'avg' } }],
    });
    expect(sql).toContain('SELECT `period` AS `_hq_key_0`, `region` AS `_hq_key_1`, toNullable(avg(`units`)) AS `_hq_total` FROM (');
    expect(sql).toContain('GROUP BY `period`, `region`) AS `_hq_nested__hq_calc_0` ON isNotDistinctFrom(`_hq_calc`.`period`, `_hq_nested__hq_calc_0`.`_hq_key_0`) AND isNotDistinctFrom(`_hq_calc`.`region`, `_hq_nested__hq_calc_0`.`_hq_key_1`)');
    expect(sql).toMatch(/toStartOfMonth\([^)]*stock\.day[^)]*\).*GROUP BY `period`, `region`, `location`/);
  });

  it('reads a measure the query does not select, and an earlier filter calculation', () => {
    const sql = sqlOf({
      dimensions: ['region'], measures: ['units'],
      calculations: [
        { name: 'web', filter: { measure: 'customers', where: [{ field: 'location', operator: 'eq', value: 'web' }] } },
        { name: 'avg_customers', nested: { measure: 'customers', grain: ['product'], then: 'avg' } },
        { name: 'min_web', nested: { measure: 'web', grain: ['product'], then: 'min' } },
      ],
    });
    expect(sql).toContain('toNullable(avg(`customers`)) AS `_hq_total`');
    expect(sql).toContain('toNullable(min(`_hq_calc_0`)) AS `_hq_total`');
    expect(sql).toContain("COUNT(DISTINCT if((stock.location = 'web'), stock.customer_id, NULL)) AS `_hq_calc_0`");
    // The filter calculation is a selected column of the query too.
    expect(sql).toMatch(/^SELECT `region`, `units`, `_hq_calc_0` AS `web`, `_hq_calc_1` AS `avg_customers`, `_hq_calc_2` AS `min_web` FROM/);
  });

  it('groups the inner stage by a relationship dimension', () => {
    const sql = sqlOf({
      dimensions: ['product'], measures: ['units'],
      calculations: [{ name: 'avg_manager_units', nested: { measure: 'units', grain: ['regionInfo.manager'], then: 'avg' } }],
    });
    expect(sql).toContain('LEFT ANY JOIN (SELECT `code`, `manager`, toNullable(1) AS `_hq_match` FROM `regions`) AS regionInfo ON stock.region_code = regionInfo.code');
    expect(sql).toContain('GROUP BY `product`, if(isNotNull(regionInfo._hq_match), regionInfo.manager, NULL)');
    // The result's grouping, and the join back, keep the product only.
    expect(sql).toContain('GROUP BY `product`) AS `_hq_nested__hq_calc_0` ON isNotDistinctFrom(`_hq_calc`.`product`, `_hq_nested__hq_calc_0`.`_hq_key_0`)');
  });

  it('accepts a grain that overlaps the selected dimensions', () => {
    const sql = sqlOf({
      dimensions: ['region', 'product'], measures: ['units'],
      calculations: [{ name: 'same', nested: { measure: 'units', grain: ['product', 'sku'], then: 'sum' } }],
    });
    expect(sql).toContain('GROUP BY `region`, `product`, `sku`');
  });

  it('reads the bucketed dimension under other, in both stages', () => {
    const sql = sqlOf({
      dimensions: ['region'], measures: ['units'],
      other: { dimension: 'region', n: 2, measure: 'units' },
      calculations: [{ name: 'avg_product_units', nested: { measure: 'units', grain: ['product'], then: 'avg' } }],
    });
    const bucketed = "if(stock.region IN (SELECT `region` FROM `_hq_other_top`), stock.region, 'Other') AS `region`";
    expect(sql.split(bucketed).length - 1).toBe(2);
  });

  it('filters on the nested value with having, after the join', () => {
    const sql = sqlOf({
      dimensions: ['region'], measures: ['units'],
      calculations: [{ name: 'avg_product_units', nested: { measure: 'units', grain: ['product'], then: 'avg' } }],
      having: [{ measure: 'avg_product_units', operator: 'gte', value: 5 }],
      orderBy: [{ field: 'avg_product_units', direction: 'desc' }],
    });
    expect(sql).toMatch(/AS `_hq_calc_windowed` WHERE `_hq_calc_0` >= \? ORDER BY `_hq_calc_0` DESC/);
  });

  it('types the output from the query alone', () => {
    expect(calculationColumns({
      calculations: [
        { name: 't', total: { measure: 'units', of: ['product'] } },
        { name: 'n', nested: { measure: 'customers', grain: ['sku'], then: 'max' } },
      ],
    })).toEqual([
      { name: 't', kind: 'total', calculation: 't', measure: 'units', type: 'number' },
      { name: 'n', kind: 'nested', calculation: 'n', measure: 'customers', type: 'number' },
    ]);
  });

  it.each([
    ['an unknown grain dimension', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: ['colour'], then: 'avg' } }] }, /Calculation "n": .*colour/],
    ['a non-groupable grain dimension', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: ['cost'], then: 'avg' } }] }, /Calculation "n": .*cost/],
    ['too many grouping dimensions', { dimensions: ['region', 'product'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: ['sku', 'location', 'customerId'], then: 'avg' } }] }, /Calculation "n": .*Too many dimensions/i],
    ['an unknown measure', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'nope', grain: ['product'], then: 'avg' } }] }, /reads unknown measure "nope"/],
    ['a window measure', { by: 'month', dimensions: ['region'], measures: ['units'], filters: RANGE, calculations: [{ name: 'n', nested: { measure: 'unitsRunning', grain: ['product'], then: 'avg' } }] }, /cannot nest "unitsRunning": it depends on a shift or window/],
    ['an empty grain', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: [], then: 'avg' } }] }, /calculations\[0\]\.nested\.grain/],
    ['an unknown then', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: ['product'], then: 'median' } }] }, /calculations\[0\]\.nested\.then/],
    ['a rank of a nested output', { dimensions: ['region'], measures: ['units'], calculations: [{ name: 'n', nested: { measure: 'units', grain: ['product'], then: 'avg' } }, { name: 'r', rank: { measure: 'n' } }] }, /calculations\[1\]\.rank\.measure/],
  ] as const)('refuses %s', (_name, query, message) => {
    expect(errors(query as DatasetQuery).join('\n')).toMatch(message);
  });

  it('refuses nested and a non-additive total on a dialect without the join, by name', () => {
    const dialect = defineDatasetSqlDialectRules({ ...clickhouseDatasetSqlDialect, name: 'elsewhere', calculationStage: undefined });
    const client = createDatasetClient({ queryBuilder: { ...createRenderingBuilderFactory(), datasetSqlDialect: dialect } });
    expect(() => client.toSQL(Stock, {
      dimensions: ['region'], measures: ['customers'],
      calculations: [
        { name: 't', total: { measure: 'customers' } },
        { name: 'n', nested: { measure: 'units', grain: ['product'], then: 'avg' } },
      ],
    }, TENANT)).toThrow(/a total of a non-additive measure, a nested calculation are not supported on the "elsewhere" dialect/);
    // An additive total is a window function every dialect has.
    expect(client.toSQL(Stock, {
      dimensions: ['region'], measures: ['units'], calculations: [{ name: 't', total: { measure: 'units' } }],
    }, TENANT)).toContain('OVER ()');
    // A per-period count total over a filled series needs the join too.
    expect(() => client.toSQL(Stock, {
      by: 'month', measures: ['rows'], filters: RANGE, fill: true,
      calculations: [{ name: 't', total: { measure: 'rows', of: ['period'] } }],
    }, TENANT)).toThrow(/a per-period total of a count over a filled series is not supported on the "elsewhere" dialect/);
  });
});
