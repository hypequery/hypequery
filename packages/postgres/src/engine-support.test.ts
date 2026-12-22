import { describe, expect, it } from 'vitest';
import { assertDatasetsSupported, belongsTo, dataset, hasMany, datasetQueryBuilderErrors, dimension, measure } from '@hypequery/datasets';
import { defineDatasetSqlDialectRules } from '@hypequery/datasets/internal';
import { createPostgresQueryBuilder, postgresDatasetSqlDialect } from './index.js';
import { Orders } from './tests/fixtures.js';

const pg = createPostgresQueryBuilder();

describe('datasets the Postgres engine cannot run are refused up front', () => {
  it('accepts the full shared fixture, time measures and relationships included', () => {
    expect(datasetQueryBuilderErrors(Orders, pg)).toEqual([]);
  });

  it('reports a ClickHouse SQL source', () => {
    const Signups = dataset('signups', {
      source: { sql: 'SELECT user_id, created_at FROM signups', dependencies: ['signups'], columns: { user_id: 'string', created_at: 'timestamp' } },
      dimensions: { userId: dimension.string({ column: 'user_id' }) },
      measures: { users: measure.countDistinct('user_id') },
    });
    expect(datasetQueryBuilderErrors(Signups, pg)).toEqual([
      'Dataset "signups": it reads a ClickHouse SQL source, which the postgres query builder cannot run.',
    ]);
  });

  it('reports final datasets, merge measures and raw SQL unsafe under Postgres lexing', () => {
    const Rollups = dataset('rollups', {
      source: 'analytics.rollups',
      final: true,
      dimensions: {
        // One literal to ClickHouse; under standard strings the DELETE is code.
        tag: dimension.string({ sql: "status || 'a\\'; DELETE FROM t; SELECT '", dependencies: ['status'] }),
      },
      measures: { users: measure.merge('uniq', 'users') },
    });
    expect(datasetQueryBuilderErrors(Rollups, pg)).toEqual([
      expect.stringMatching(/^Dataset "rollups": dimension "tag" sql/),
      'Dataset "rollups": final: true needs a row-version modifier (ClickHouse FINAL), which the postgres query builder does not have.',
      'Dataset "rollups": measure "users" uses merge, which the postgres query builder does not support.',
    ]);
    expect(() => assertDatasetsSupported([Orders, Rollups], pg)).toThrow(/cannot run on this query builder:\n- Dataset "rollups"/);
  });

  it('accepts nested and total measures, and reports them on an engine that does not declare them', () => {
    const Sales = dataset('sales', {
      source: 'analytics.sales',
      dimensions: { sku: dimension.string(), product: dimension.string() },
      measures: {
        units: measure.sum('units'),
        peakSkuUnits: measure.nested('units', { grain: ['sku'], then: 'max' }),
        productUnits: measure.total('units', { keep: ['product'] }),
      },
    });
    expect(datasetQueryBuilderErrors(Sales, pg)).toEqual([]);
    const elsewhere = { ...pg, datasetSqlDialect: defineDatasetSqlDialectRules({ ...postgresDatasetSqlDialect, name: 'elsewhere', multiStageMeasures: undefined }) };
    expect(datasetQueryBuilderErrors(Sales, elsewhere as never)).toEqual([
      'Dataset "sales": measure "peakSkuUnits" is a nested measure, which the elsewhere query builder does not support.',
      'Dataset "sales": measure "productUnits" is a total measure, which the elsewhere query builder does not support.',
    ]);
  });

  it('reports min and max over a boolean dimension, which Postgres has no aggregate for', () => {
    const Flags = dataset('flags', {
      source: 'analytics.flags',
      dimensions: { isGift: dimension.boolean({ column: 'is_gift' }), amount: dimension.number() },
      measures: { anyGift: measure.max('isGift'), allGift: measure.min('isGift'), top: measure.max('amount'), rawGift: measure.max('is_gift') },
    });
    expect(datasetQueryBuilderErrors(Flags, pg)).toEqual([
      expect.stringMatching(/^Dataset "flags": measure "anyGift" takes the max of boolean field "isGift"/),
      expect.stringMatching(/^Dataset "flags": measure "allGift" takes the min of boolean field "isGift"/),
      expect.stringMatching(/^Dataset "flags": measure "rawGift" takes the max of boolean field "is_gift"/),
    ]);
  });

  it('checks only selectable measures on an unregistered relationship target', () => {
    const Customers = dataset('customers', {
      source: 'customers',
      dimensions: { id: dimension.number(), vip: dimension.boolean() },
      measures: { anyVip: measure.max('vip'), hidden: measure.sum('id'), users: measure.countDistinct('id') },
    });
    const Sales = dataset('sales', {
      source: 'sales',
      dimensions: { customerId: dimension.number() },
      measures: { n: measure.count('customerId') },
      relationships: { customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }) },
    });
    expect(datasetQueryBuilderErrors(Sales, pg)).toEqual([
      expect.stringMatching(/measure "customer.anyVip" takes the max of boolean field "vip"/),
    ]);
  });

  it('reports a relationship to a final dataset', () => {
    const Versions = dataset('versions', {
      source: 'analytics.versions', final: true,
      dimensions: { id: dimension.number() }, measures: { n: measure.count('id') },
    });
    const Events = dataset('events', {
      source: 'analytics.events',
      dimensions: { versionId: dimension.number({ column: 'version_id' }) },
      measures: { n: measure.count('versionId') },
      relationships: { version: belongsTo(() => Versions, { from: 'version_id', to: 'id' }) },
    });
    expect(datasetQueryBuilderErrors(Events, pg)).toEqual([
      'Dataset "events": relationship "version" joins final dataset "versions", which the postgres query builder cannot read with FINAL.',
    ]);
  });

  it('ignores to-many links, which no query joins', () => {
    const Versions = dataset('versions', {
      source: 'analytics.versions', final: true,
      dimensions: { id: dimension.number(), eventId: dimension.number({ column: 'event_id' }) },
      measures: { n: measure.count('id') },
    });
    const Events = dataset('events', {
      source: 'analytics.events',
      dimensions: { id: dimension.number() },
      measures: { n: measure.count('id') },
      relationships: { versions: hasMany(() => Versions, { from: 'id', to: 'event_id' }) },
    });
    expect(datasetQueryBuilderErrors(Events, pg)).toEqual([]);
    expect(datasetQueryBuilderErrors(Events, { table: () => ({}) } as never)).toEqual([]);
  });
});
