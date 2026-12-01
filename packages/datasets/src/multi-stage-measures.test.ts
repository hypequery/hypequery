import { describe, expect, it } from 'vitest';
import { validateProtocolDeploymentContractV3 } from '@hypequery/protocol';
import { createQueryBuilder } from '../../clickhouse/src/index.js';
import { dataset, dimension, divide, measure } from './index.js';
import { getDatasetCatalog } from './catalog.js';
import { projectAgentSafeCatalog } from './agent-catalog.js';
import { buildProtocolDeploymentContract } from './protocol-deployment-adapter.js';
import { rehydrateProtocolDatasets } from './protocol-rehydrate.js';
import { createDatasetClient } from './executor.js';
import { validateDatasetQueryInput } from './utils/dataset-query-validation.js';
import { datasetCacheKey, resolveProtocolCacheKeySettings } from './cache/protocol-cache-keys.js';
import { filtersForTotal, totalFilterScopes } from './utils/total-filter-removal.js';

const dimensions = {
  day: dimension.timestamp(), region: dimension.string(), product: dimension.string(),
  sku: dimension.string(), note: dimension.string({ groupable: false }),
};

function inventory(measures: Record<string, unknown>) {
  return dataset('inventory', {
    source: 'inventory', timeKey: 'day', dimensions,
    measures: { units: measure.sum('units'), users: measure.approxCountDistinct('sku'), ...measures } as never,
  });
}

const model = () => inventory({
  peakSkuUnits: measure.nested('units', { grain: ['sku'], then: 'max', label: 'Peak SKU units' }),
  avgProductPeak: measure.nested('peakSkuUnits', { grain: ['product'], then: 'avg' }),
  productUnits: measure.total('units', { keep: ['product'] }),
  unitsAllSkus: measure.total('units', { exclude: ['sku'] }),
  allRegions: measure.total('units', { exclude: ['region'], removeFilters: true }),
  avgDaily: measure.nested('units', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' }),
  peakUsers: measure.nested('users', { grain: ['region'], then: 'max' }),
  share: measure.derived({ uses: { units: 'units', total: 'productUnits' }, formula: ({ units, total }) => divide(units, total) }),
});

describe('nested and total measures (RFC 0034)', () => {
  it.each([
    ['a missing input', { n: measure.nested('nothing', { grain: ['sku'], then: 'max' }) }, /reads missing measure "nothing"/],
    ['a window input', {
      w: measure.trailing('units', { amount: 7, unit: 'day' }), n: measure.nested('w', { grain: ['sku'], then: 'max' }),
    }, /must read a base, derived, nested or total measure/],
    ['an unknown grain', { n: measure.nested('units', { grain: ['shelf'], then: 'max' }) }, /unknown dimension "shelf"/],
    ['a non-groupable grain', { n: measure.nested('units', { grain: ['note'], then: 'max' }) }, /not groupable/],
    ['the time key as a grain', { n: measure.nested('units', { grain: ['day'], then: 'max' }) }, /use timeGrain/],
    ['a relationship grain', { n: measure.nested('units', { grain: ['customer.tier'], then: 'max' }) }, /own dimensions/],
    ['an empty grain without a time grain', { n: measure.nested('units', { grain: [], then: 'max' }) }, /at least one dimension/],
    ['an unknown reduction', { n: measure.nested('units', { grain: ['sku'], then: 'median' as never }) }, /then must be one of/],
    ['a fill without a time grain', { n: measure.nested('units', { grain: ['sku'], fillTimeGrain: true, then: 'avg' }) }, /requires timeGrain/],
    ['a fill over a distinct count', { n: measure.nested('users', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' }) }, /sum or count base measure/],
    ['a total with both keep and exclude', { t: measure.total('units', { keep: ['sku'], exclude: ['sku'] } as never) }, /exactly one of keep or exclude/],
    ['an empty exclude', { t: measure.total('units', { exclude: [] }) }, /at least one dimension/],
    ['removeFilters that is not true', { t: measure.total('units', { exclude: ['sku'], removeFilters: 'yes' as never }) }, /removeFilters must be true/],
    ['a cycle', {
      a: measure.nested('b', { grain: ['sku'], then: 'max' }), b: measure.total('a', { keep: [] }),
    }, /dependency cycle/],
    ['a chain of four', {
      a: measure.nested('units', { grain: ['sku'], then: 'max' }), b: measure.nested('a', { grain: ['product'], then: 'avg' }),
      c: measure.total('b', { keep: [] }), d: measure.nested('c', { grain: ['region'], then: 'min' }),
    }, /chains more than 3/],
  ])('refuses %s when the dataset is defined', (_label, measures, message) => {
    expect(() => inventory(measures)).toThrow(message);
  });

  it('publishes contract 3 records that rehydrate to the same definitions', () => {
    const contract = buildProtocolDeploymentContract([model()]);
    expect(contract.version).toBe(3);
    const measures = contract.datasets[0]!.measures as readonly Record<string, unknown>[];
    expect(measures.filter(entry => entry.kind === 'nested' || entry.kind === 'total')).toEqual([
      { kind: 'nested', name: 'peakSkuUnits', measure: 'units', label: 'Peak SKU units', grain: ['sku'], then: 'max' },
      { kind: 'nested', name: 'avgProductPeak', measure: 'peakSkuUnits', grain: ['product'], then: 'avg' },
      { kind: 'total', name: 'productUnits', measure: 'units', keep: ['product'] },
      { kind: 'total', name: 'unitsAllSkus', measure: 'units', exclude: ['sku'] },
      { kind: 'total', name: 'allRegions', measure: 'units', exclude: ['region'], removeFilters: true },
      { kind: 'nested', name: 'avgDaily', measure: 'units', grain: [], timeGrain: 'day', fillTimeGrain: true, then: 'avg' },
      { kind: 'nested', name: 'peakUsers', measure: 'users', approximate: true, grain: ['region'], then: 'max' },
    ]);
    expect(() => validateProtocolDeploymentContractV3(contract)).not.toThrow();
    const rehydrated = rehydrateProtocolDatasets(contract.datasets).inventory!;
    const again = buildProtocolDeploymentContract([rehydrated]);
    expect(again).toEqual(contract);
  });

  it('lists them in the catalog and the agent-safe projection with their kind and grouping', () => {
    const catalog = getDatasetCatalog(model());
    expect(catalog.measures.avgProductPeak).toMatchObject({ kind: 'nested', measure: 'peakSkuUnits', grain: ['product'], then: 'avg' });
    expect(catalog.measures.productUnits).toMatchObject({ kind: 'total', measure: 'units', keep: ['product'] });
    expect(catalog.measures.peakUsers).toMatchObject({ approximate: true });
    expect(catalog.measures.avgDaily).not.toHaveProperty('requiresTimeRange');
    expect(catalog.orderableFields).toContain('avgProductPeak');
    const agent = projectAgentSafeCatalog({ inventory: model() });
    const fromContract = projectAgentSafeCatalog(buildProtocolDeploymentContract([model()]));
    for (const projected of [agent, fromContract]) {
      const measures = projected.datasets[0]!.measures;
      expect(measures.find(entry => entry.name === 'avgProductPeak')).toMatchObject({ kind: 'nested', grain: ['product'], then: 'avg' });
      expect(measures.find(entry => entry.name === 'unitsAllSkus')).toMatchObject({ kind: 'total', exclude: ['sku'] });
    }
  });

  it('checks the query: stage width, weeks inside months, a filled range', () => {
    const limited = dataset('limited', {
      source: 'inventory', timeKey: 'day', dimensions, limits: { maxDimensions: 2 },
      measures: {
        units: measure.sum('units'),
        n: measure.nested('units', { grain: ['sku', 'product'], then: 'max' }),
        weekly: measure.nested('units', { timeGrain: 'week', then: 'max' }),
        filled: measure.nested('units', { timeGrain: 'day', fillTimeGrain: true, then: 'avg' }),
      },
    });
    expect(validateDatasetQueryInput(limited, { dimensions: ['region'], measures: ['n'] }).errors)
      .toEqual(['Measure "n" groups a stage by 3 dimensions (max 2).']);
    expect(validateDatasetQueryInput(limited, { measures: ['weekly'], by: 'quarter' }).errors[0]).toMatch(/week inside quarter/);
    expect(validateDatasetQueryInput(limited, { measures: ['weekly'], by: 'week' }).valid).toBe(true);
    expect(validateDatasetQueryInput(limited, { measures: ['filled'] }).errors[0]).toMatch(/bounded time range/);
  });

  it('refuses a total whose kept dimensions the query does not group by, and a time grain coarser than the buckets', () => {
    const ds = model();
    expect(validateDatasetQueryInput(ds, { dimensions: ['region'], measures: ['productUnits'] }).errors[0])
      .toMatch(/total per product, so the query must group by product/);
    expect(validateDatasetQueryInput(ds, { dimensions: ['region', 'product'], measures: ['productUnits'] }).valid).toBe(true);
    // A chain that groups by the kept dimension in an earlier stage is fine.
    const chained = inventory({
      productUnits: measure.total('units', { keep: ['product'] }),
      avgProductUnits: measure.nested('productUnits', { grain: ['product'], then: 'avg' }),
    });
    expect(validateDatasetQueryInput(chained, { measures: ['avgProductUnits'] }).valid).toBe(true);
    expect(validateDatasetQueryInput(ds, { measures: ['avgDaily'], by: 'hour', filters: [
      { field: 'day', operator: 'gte', value: '2026-01-01T00:00:00Z' }, { field: 'day', operator: 'lt', value: '2026-01-02T00:00:00Z' },
    ] }).errors[0]).toMatch(/groups by day inside hour buckets/);
  });

  it('checks the stages a window or shift calculation reads, even when the input is not selected', () => {
    const limited = dataset('limited', {
      source: 'inventory', timeKey: 'day', dimensions, limits: { maxDimensions: 2 },
      measures: {
        units: measure.sum('units'),
        wide: measure.nested('units', { grain: ['sku', 'product', 'region'], then: 'max' }),
        weekly: measure.nested('units', { timeGrain: 'week', then: 'max' }),
      },
    });
    const range = [
      { field: 'day', operator: 'gte' as const, value: '2026-01-01T00:00:00Z' },
      { field: 'day', operator: 'lt' as const, value: '2026-04-01T00:00:00Z' },
    ];
    const trailing = validateDatasetQueryInput(limited, {
      measures: [], by: 'month', filters: range,
      calculations: [{ name: 'rolling', window: { measure: 'wide', trailing: { amount: 2, unit: 'month' } } }],
    });
    expect(trailing.errors.join(' ')).toMatch(/groups a stage by 3 dimensions \(max 2\)/);
    const shifted = validateDatasetQueryInput(limited, {
      measures: [], by: 'month', filters: range,
      calculations: [{ name: 'prior', shift: { measure: 'weekly', amount: 1, unit: 'month' } }],
    });
    expect(shifted.errors.join(' ')).toMatch(/week inside month/);
  });

  it('removes a declared filter on the physical column a dropped dimension reads', () => {
    const coded = dataset('coded', {
      source: 'inventory', timeKey: 'day',
      dimensions: { day: dimension.timestamp(), region: dimension.string({ column: 'region_code' }), sku: dimension.string() },
      filters: { byRegion: { __type: 'filter_definition', field: 'region_code', operators: ['eq'] } },
      measures: { units: measure.sum('units'), allRegions: measure.total('units', { exclude: ['region'], removeFilters: true }) },
    } as never);
    const total = coded.measures.allRegions as never;
    const kept = filtersForTotal(coded, total, [
      { field: 'byRegion', operator: 'eq', value: 'EU' },
      { field: 'region_code', operator: 'eq', value: 'EU' },
      { field: 'sku', operator: 'eq', value: 'S1' },
    ]);
    expect(kept).toEqual([{ field: 'sku', operator: 'eq', value: 'S1' }]);
  });

  it('keys filter scopes without serializing filter values', () => {
    const big = { field: 'sku', operator: 'eq' as const, value: 10n as never };
    const region = { field: 'region', operator: 'eq' as const, value: 'EU' };
    const scopes = totalFilterScopes(model(), ['allRegions', 'peakSkuUnits'], [big, region]);
    expect([...scopes.scopes.values()]).toEqual([[big, region], [big]]);
    expect(scopes.scopes.get(scopes.next(scopes.root, 'allRegions'))).toEqual([big]);
  });

  it('runs a removeFilters total uncached under enforced constraints', () => {
    const settings = resolveProtocolCacheKeySettings({ secret: new Uint8Array(32).fill(7) }, false);
    const constrained = { runtime: { constraints: [{ field: 'region', operator: 'eq' as const, value: 'EU' }] } };
    const key = (measures: string[], context?: typeof constrained) => datasetCacheKey(
      settings, model(), { dimensions: ['region'], measures, limit: 10 }, context as never, undefined,
    );
    // A caller filter on region is ignored by the total, an enforced constraint is not,
    // so the two can't share the preimage's merged filter list.
    expect(key(['allRegions'], constrained)).toBeUndefined();
    expect(key(['allRegions'])).toBeDefined();
    expect(key(['unitsAllSkus'], constrained)).toBeDefined();
  });

  it('plans every stage from one scoped source', () => {
    const client = createDatasetClient({ queryBuilder: createQueryBuilder({ host: 'http://localhost:8123' }) });
    const sql = client.toSQL(model(), { dimensions: ['region'], measures: ['avgProductPeak'] });
    // Only the source CTE reads the table; every stage reads a CTE.
    expect(sql.match(/FROM inventory\b/g)).toHaveLength(1);
    expect(sql).toContain('avgOrNull(_hq_value)');
    expect(sql).toContain('maxOrNull(_hq_value)');
  });
});
