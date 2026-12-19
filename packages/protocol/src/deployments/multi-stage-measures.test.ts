import { describe, expect, it } from 'vitest';
import {
  ProtocolDeploymentError,
  datasetContract3Features,
  validateProtocolDeploymentContract,
  validateProtocolDeploymentContractAtLowestVersion,
  validateProtocolDeploymentContractV3,
} from './index.js';

type Measure = Record<string, unknown>;

const column = (name: string, type = 'string', groupable = true) => ({
  name, type, source: { kind: 'column', column: name }, filterable: true, groupable,
});

function contract(measures: readonly Measure[], overrides: Record<string, unknown> = {}) {
  return {
    kind: 'hypequery-deployment',
    version: 3,
    datasets: [{
      name: 'inventory',
      source: 'inventory',
      tenant: { kind: 'not-required' },
      dimensions: [
        column('region'), column('product'), column('sku'), column('note', 'string', false),
        column('units', 'number'), column('day', 'timestamp'),
      ],
      measures: [
        { name: 'units', aggregation: 'sum', field: 'units', filters: [] },
        { name: 'rows', aggregation: 'count', field: 'units', filters: [] },
        { name: 'skus', aggregation: 'approxCountDistinct', field: 'sku', filters: [], approximate: true },
        ...measures,
      ],
      allowedFilters: [],
      relationships: [],
      timeField: 'day',
      ...overrides,
    }],
  };
}

const peak = { name: 'peakSkuUnits', kind: 'nested', measure: 'units', grain: ['sku'], then: 'max' };
const avgPeak = { name: 'avgProductPeak', kind: 'nested', measure: 'peakSkuUnits', grain: ['product'], then: 'avg' };
const productUnits = { name: 'productUnits', kind: 'total', measure: 'units', keep: ['product'] };

function failure(input: unknown): { code: string; path: string } | undefined {
  try {
    validateProtocolDeploymentContractV3(input);
    return undefined;
  } catch (error) {
    if (error instanceof ProtocolDeploymentError) return { code: error.code, path: error.path };
    throw error;
  }
}

describe('multi-stage measures (RFC 0034)', () => {
  it('accepts nested and total measures, chains, and derived measures over them', () => {
    const value = contract([
      peak, avgPeak, productUnits,
      { name: 'unitsAllSkus', kind: 'total', measure: 'units', exclude: ['sku'] },
      { name: 'grandUnits', kind: 'total', measure: 'units', keep: [] },
      { name: 'allRegionsUnits', kind: 'total', measure: 'units', exclude: ['region'], removeFilters: true },
      { name: 'avgDailyUnits', kind: 'nested', measure: 'units', grain: [], timeGrain: 'day', fillTimeGrain: true, then: 'avg' },
      {
        name: 'productShare', kind: 'derived',
        uses: [{ alias: 'units', measure: 'units' }, { alias: 'total', measure: 'productUnits' }],
        expression: { kind: 'binary', operator: 'divide', left: { kind: 'reference', name: 'units' }, right: { kind: 'reference', name: 'total' } },
      },
      { name: 'avgShare', kind: 'nested', measure: 'productShare', grain: ['product'], then: 'avg' },
    ]);
    const [dataset] = validateProtocolDeploymentContractV3(value).datasets;
    expect(dataset!.measures.map(measure => (measure as { kind?: string }).kind ?? 'base'))
      .toEqual(['base', 'base', 'base', 'nested', 'nested', 'total', 'total', 'total', 'total', 'nested', 'derived', 'nested']);
    expect(datasetContract3Features(dataset!)).toEqual(['approxCountDistinct', 'nestedMeasures', 'totalMeasures']);
  });

  it('forces contract 3 under the lowest-version rule', () => {
    const value = contract([peak]);
    const dataset = value.datasets[0]!;
    // Without the approximate measure, the nested measure alone forces contract 3.
    const exact = { ...value, datasets: [{ ...dataset, measures: dataset.measures.filter(measure => measure.name !== 'skus') }] };
    expect(validateProtocolDeploymentContractAtLowestVersion(exact).version).toBe(3);
    const { allowedFilters: _allowed, ...v2Dataset } = exact.datasets[0]!;
    expect(() => validateProtocolDeploymentContract({ ...exact, version: 2, datasets: [{ ...v2Dataset, filters: [] }] }))
      .toThrow(ProtocolDeploymentError);
  });

  it('carries the approximate marker exactly when the measure it reads is approximate', () => {
    const approximate = { name: 'peakSkus', kind: 'nested', measure: 'skus', grain: ['product'], then: 'max' };
    expect(failure(contract([approximate]))).toEqual({
      code: 'HQ_DEPLOYMENT_INVALID_VALUE', path: '$.datasets[0].measures[3].approximate',
    });
    expect(failure(contract([{ ...approximate, approximate: true }]))).toBeUndefined();
    expect(failure(contract([{ ...approximate, approximate: true }, {
      name: 'avgPeakSkus', kind: 'nested', measure: 'peakSkus', grain: ['region'], then: 'avg', approximate: true,
    }]))).toBeUndefined();
    expect(failure(contract([{ ...peak, approximate: true }]))?.path).toBe('$.datasets[0].measures[3].approximate');
  });

  it.each([
    ['an unknown measure', [{ ...peak, measure: 'missing' }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].measure'],
    ['a window input', [
      { kind: 'window', requiresTimeRange: true, name: 'units7d', measure: 'units', trailing: { amount: 7, unit: 'day' } },
      { ...peak, measure: 'units7d' },
    ], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[4].measure'],
    ['a derived input over a shift', [
      { kind: 'shift', requiresTimeRange: true, name: 'unitsPrior', measure: 'units', interval: { amount: 1, unit: 'year' } },
      { name: 'prior', kind: 'derived', uses: [{ alias: 'p', measure: 'unitsPrior' }], expression: { kind: 'call', function: 'nullIfZero', args: [{ kind: 'reference', name: 'p' }] } },
      { ...peak, measure: 'prior' },
    ], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[5].measure'],
    ['a self reference', [{ ...peak, measure: 'peakSkuUnits' }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].measure'],
    ['a cycle through a derived measure', [
      { ...peak, measure: 'ratio' },
      { name: 'ratio', kind: 'derived', uses: [{ alias: 'p', measure: 'peakSkuUnits' }], expression: { kind: 'call', function: 'nullIfZero', args: [{ kind: 'reference', name: 'p' }] } },
    ], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].measure'],
    ['a chain deeper than three', [
      peak, avgPeak,
      { name: 'third', kind: 'nested', measure: 'avgProductPeak', grain: ['region'], then: 'max' },
      { name: 'fourth', kind: 'total', measure: 'third', keep: [] },
    ], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[6].measure'],
    ['an unknown grain dimension', [{ ...peak, grain: ['shelf'] }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].grain[0]'],
    ['a non-groupable grain dimension', [{ ...peak, grain: ['note'] }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].grain[0]'],
    ['the time field as a grain', [{ ...peak, grain: ['day'] }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].grain[0]'],
    ['a qualified grain', [{ ...peak, grain: ['customer.segment'] }], 'HQ_DEPLOYMENT_INVALID_IDENTIFIER', 'measures[3].grain[0]'],
    ['a duplicate grain', [{ ...peak, grain: ['sku', 'sku'] }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].grain'],
    ['more than eight grain dimensions', [{ ...peak, grain: Array.from({ length: 9 }, (_, index) => `d${index}`) }], 'HQ_DEPLOYMENT_TOO_MANY_ITEMS', 'measures[3].grain'],
    ['an empty grain without a time grain', [{ ...peak, grain: [] }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].grain'],
    ['an unknown reduction', [{ ...peak, then: 'median' }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].then'],
    ['an unknown time grain', [{ ...peak, timeGrain: 'fortnight' }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].timeGrain'],
    ['a fill without a time grain', [{ ...peak, fillTimeGrain: true }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].fillTimeGrain'],
    ['a fill that is not true', [{ ...peak, timeGrain: 'day', fillTimeGrain: false }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].fillTimeGrain'],
    ['a fill over a non-additive input', [
      { name: 'avgUnits', aggregation: 'avg', field: 'units', filters: [] },
      { ...peak, measure: 'avgUnits', timeGrain: 'day', fillTimeGrain: true },
    ], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[4].fillTimeGrain'],
    ['a total with both keep and exclude', [{ ...productUnits, exclude: ['sku'] }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3]'],
    ['a total with neither', [{ name: 't', kind: 'total', measure: 'units' }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3]'],
    ['an empty exclude', [{ name: 't', kind: 'total', measure: 'units', exclude: [] }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].exclude'],
    ['removeFilters that is not true', [{ ...productUnits, removeFilters: false }], 'HQ_DEPLOYMENT_INVALID_VALUE', 'measures[3].removeFilters'],
    ['removeFilters on a nested measure', [{ ...peak, removeFilters: true }], 'HQ_DEPLOYMENT_UNKNOWN_FIELD', 'measures[3].removeFilters'],
    ['an unknown kept dimension', [{ ...productUnits, keep: ['shelf'] }], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].keep[0]'],
    ['a grain on a total', [{ ...productUnits, grain: ['sku'] }], 'HQ_DEPLOYMENT_UNKNOWN_FIELD', 'measures[3].grain'],
    ['keep on a nested measure', [{ ...peak, keep: ['sku'] }], 'HQ_DEPLOYMENT_UNKNOWN_FIELD', 'measures[3].keep'],
    ['a missing reduction', [{ name: 'n', kind: 'nested', measure: 'units', grain: ['sku'] }], 'HQ_DEPLOYMENT_TYPE', 'measures[3].then'],
    ['a derived measure reading an unknown measure', [
      { name: 'ratio', kind: 'derived', uses: [{ alias: 'p', measure: 'nothing' }], expression: { kind: 'call', function: 'nullIfZero', args: [{ kind: 'reference', name: 'p' }] } },
    ], 'HQ_DEPLOYMENT_INVALID_REFERENCE', 'measures[3].uses[0].measure'],
  ])('rejects %s', (_label, measures, code, path) => {
    expect(failure(contract(measures as Measure[]))).toEqual({ code, path: `$.datasets[0].${path}` });
  });

  it('refuses a time grain on a dataset without a time field', () => {
    expect(failure(contract([{ ...peak, timeGrain: 'day' }], { timeField: undefined }))).toEqual({
      code: 'HQ_DEPLOYMENT_INVALID_REFERENCE', path: '$.datasets[0].measures[3].timeGrain',
    });
  });

  it('refuses a dimension that reads the time column under another name', () => {
    const value = contract([{ ...peak, grain: ['createdOn'] }], {
      dimensions: [column('sku'), column('units', 'number'), { ...column('createdOn', 'timestamp'), source: { kind: 'column', column: 'day' } }],
    });
    expect(failure(value)).toEqual({ code: 'HQ_DEPLOYMENT_INVALID_REFERENCE', path: '$.datasets[0].measures[3].grain[0]' });
  });
});
