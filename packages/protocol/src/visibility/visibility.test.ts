import { describe, expect, it } from 'vitest';
import type { ProtocolDeploymentDataset } from '../deployments/index.js';
import {
  ProtocolFieldVisibilityError,
  resolveProtocolVisibleDatasetFields,
  validateProtocolFieldVisibility,
} from './index.js';

const dimension = (name: string) => ({
  name,
  type: 'string',
  source: { kind: 'column', column: name },
  filterable: true,
  groupable: true,
});

const shipments = {
  name: 'shipments',
  source: 'analytics.shipments',
  tenant: { kind: 'required', field: 'tenant_id' },
  timeField: 'shippedAt',
  dimensions: ['carrier', 'region', 'shippedAt', 'accountId'].map(dimension),
  measures: [
    { name: 'shipments', aggregation: 'count', field: 'carrier', filters: [] },
    { name: 'freightCost', aggregation: 'sum', field: 'carrier', filters: [] },
    {
      kind: 'derived',
      name: 'costPerShipment',
      uses: [
        { alias: 'cost', measure: 'freightCost' },
        { alias: 'count', measure: 'shipments' },
      ],
      expression: { kind: 'reference', name: 'cost' },
    },
  ],
  filters: [
    { name: 'region', field: 'region', operators: ['eq', 'in'] },
    { name: 'accountId', field: 'accountId', operators: ['eq'] },
    { name: 'customerSegment', field: 'customer.segment', operators: ['eq'] },
  ],
  relationships: [
    { name: 'customer', kind: 'belongsTo', target: 'customers', from: 'accountId', to: 'id', queryable: true },
  ],
} as unknown as ProtocolDeploymentDataset;

const customers = {
  name: 'customers',
  source: 'analytics.customers',
  tenant: { kind: 'required', field: 'tenant_id' },
  dimensions: ['id', 'segment', 'creditLimit'].map(dimension),
  measures: [],
  filters: [],
  relationships: [],
} as unknown as ProtocolDeploymentDataset;

const datasets = new Map([
  ['shipments', shipments],
  ['customers', customers],
]);

function visibility(entries: Record<string, unknown>) {
  return validateProtocolFieldVisibility({
    kind: 'hypequery-field-visibility',
    version: 1,
    datasets: entries,
  });
}

describe('field visibility', () => {
  it('normalizes a valid policy and freezes it', () => {
    const policy = visibility({
      shipments: { dimensions: ['region', 'carrier'], measures: '*' },
    });
    expect(policy.datasets.shipments).toEqual({ dimensions: ['carrier', 'region'], measures: '*' });
    expect(Object.isFrozen(policy.datasets.shipments)).toBe(true);
  });

  it.each([
    [{ kind: 'hypequery-field-visibility', version: 2, datasets: {} }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: {}, extra: true }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { 'bad name': { dimensions: '*', measures: '*' } } }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: '*' } } }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: ['x', 'x'], measures: '*' } } }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: 'all', measures: '*' } } }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: ['a.b'], measures: '*' } } }],
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: new Array(1), measures: '*' } } }],
    // eslint-disable-next-line no-sparse-arrays
    [{ kind: 'hypequery-field-visibility', version: 1, datasets: { a: { dimensions: '*', measures: ['x', , 'y'] } } }],
  ])('fails closed on a malformed policy', (input) => {
    expect(() => validateProtocolFieldVisibility(input)).toThrow(ProtocolFieldVisibilityError);
  });

  it('hides a dataset the policy does not name', () => {
    const policy = visibility({ customers: { dimensions: '*', measures: '*' } });
    expect(resolveProtocolVisibleDatasetFields(shipments, datasets, policy)).toBeNull();
  });

  it('exposes everything, including later fields, under *', () => {
    const policy = visibility({
      shipments: { dimensions: '*', measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    const visible = resolveProtocolVisibleDatasetFields(shipments, datasets, policy)!;
    expect([...visible.dimensions].sort()).toEqual([
      'accountId', 'carrier', 'customer.creditLimit', 'customer.id', 'customer.segment',
      'region', 'shippedAt',
    ]);
    expect([...visible.measures].sort()).toEqual(['costPerShipment', 'freightCost', 'shipments']);
    expect([...visible.filters].sort()).toEqual(['accountId', 'customerSegment', 'region']);
    expect(visible.timeField).toBe(true);
  });

  it('narrows dimensions, the filters over them, and the time field', () => {
    const policy = visibility({
      shipments: { dimensions: ['carrier', 'region', 'notAField'], measures: ['shipments'] },
    });
    const visible = resolveProtocolVisibleDatasetFields(shipments, datasets, policy)!;
    expect([...visible.dimensions].sort()).toEqual(['carrier', 'region']);
    expect([...visible.measures]).toEqual(['shipments']);
    expect([...visible.filters]).toEqual(['region']);
    expect(visible.timeField).toBe(false);
  });

  it('hides a derived measure whose inputs are hidden, even when listed', () => {
    const policy = visibility({
      shipments: { dimensions: '*', measures: ['shipments', 'costPerShipment'] },
    });
    const visible = resolveProtocolVisibleDatasetFields(shipments, datasets, policy)!;
    // costPerShipment x shipments would recover the hidden freightCost.
    expect([...visible.measures]).toEqual(['shipments']);
  });

  it('hides a nested or total measure that groups by a hidden dimension (RFC 0034)', () => {
    const withStages = {
      ...shipments,
      measures: [
        ...shipments.measures,
        { kind: 'nested', name: 'peakCarrier', measure: 'shipments', grain: ['carrier'], then: 'max' },
        { kind: 'nested', name: 'avgPeak', measure: 'peakCarrier', grain: ['region'], then: 'avg' },
        { kind: 'total', name: 'regionShipments', measure: 'shipments', keep: ['region'] },
        { kind: 'nested', name: 'avgDaily', measure: 'shipments', grain: [], timeGrain: 'day', then: 'avg' },
      ],
    } as unknown as ProtocolDeploymentDataset;
    const all = resolveProtocolVisibleDatasetFields(withStages, datasets, visibility({
      shipments: { dimensions: '*', measures: '*' },
    }))!;
    expect([...all.measures]).toEqual(expect.arrayContaining(['peakCarrier', 'avgPeak', 'regionShipments', 'avgDaily']));
    const narrowed = resolveProtocolVisibleDatasetFields(withStages, datasets, visibility({
      shipments: { dimensions: ['region', 'accountId'], measures: '*' },
    }))!;
    // A hidden carrier hides the measure grouped by it and every measure that reads it;
    // a hidden time field hides the time-grain measure.
    expect([...narrowed.measures]).toEqual(['shipments', 'freightCost', 'costPerShipment', 'regionShipments']);
  });

  it('hides a time measure when the time field is hidden', () => {
    const withWindow = {
      ...shipments,
      measures: [
        ...shipments.measures,
        { kind: 'window', name: 'rollingShipments', measure: 'shipments' },
      ],
    } as unknown as ProtocolDeploymentDataset;
    const hiddenTime = visibility({
      shipments: { dimensions: ['carrier'], measures: '*' },
    });
    expect(resolveProtocolVisibleDatasetFields(withWindow, datasets, hiddenTime)!.measures.has('rollingShipments'))
      .toBe(false);
    const shownTime = visibility({
      shipments: { dimensions: ['carrier', 'shippedAt'], measures: '*' },
    });
    expect(resolveProtocolVisibleDatasetFields(withWindow, datasets, shownTime)!.measures.has('rollingShipments'))
      .toBe(true);
  });

  it('exposes a joined field only when the target dataset shows it', () => {
    const hiddenTarget = visibility({ shipments: { dimensions: '*', measures: '*' } });
    const hidden = resolveProtocolVisibleDatasetFields(shipments, datasets, hiddenTarget)!;
    expect([...hidden.dimensions].some(name => name.startsWith('customer.'))).toBe(false);
    expect(hidden.filters.has('customerSegment')).toBe(false);

    const partial = visibility({
      shipments: { dimensions: '*', measures: '*' },
      customers: { dimensions: ['segment'], measures: [] },
    });
    const visible = resolveProtocolVisibleDatasetFields(shipments, datasets, partial)!;
    expect(visible.dimensions.has('customer.segment')).toBe(true);
    expect(visible.dimensions.has('customer.creditLimit')).toBe(false);
    expect(visible.filters.has('customerSegment')).toBe(true);
  });

  it('hides a join whose local key is hidden, so the key cannot be read back through it', () => {
    const policy = visibility({
      shipments: { dimensions: ['carrier'], measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    const visible = resolveProtocolVisibleDatasetFields(shipments, datasets, policy)!;
    // customer.id would equal the hidden accountId on every row.
    expect([...visible.dimensions]).toEqual(['carrier']);
    expect(visible.relationships.size).toBe(0);
    expect(visible.filters.has('customerSegment')).toBe(false);
  });

  it('matches join keys by the column a visible dimension reads, not by its name', () => {
    // Visible `account_id` reads public_id; hidden `privateAccount` reads the
    // account_id column the join actually uses.
    const renamed = {
      ...shipments,
      dimensions: [
        dimension('carrier'),
        { ...dimension('account_id'), source: { kind: 'column', column: 'public_id' } },
        { ...dimension('privateAccount'), source: { kind: 'column', column: 'account_id' } },
      ],
      filters: [],
      relationships: [{ ...shipments.relationships[0], from: 'account_id' }],
    } as unknown as ProtocolDeploymentDataset;
    const policy = visibility({
      shipments: { dimensions: ['carrier', 'account_id'], measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    const visible = resolveProtocolVisibleDatasetFields(renamed, datasets, policy)!;
    expect(visible.relationships.size).toBe(0);
    expect([...visible.dimensions].some(name => name.startsWith('customer.'))).toBe(false);

    const keyShown = visibility({
      shipments: { dimensions: ['carrier', 'privateAccount'], measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    expect([...resolveProtocolVisibleDatasetFields(renamed, datasets, keyShown)!.relationships]).toEqual(['customer']);
  });

  it('checks every column of a composite join key', () => {
    const composite = {
      ...shipments,
      dimensions: [
        ...shipments.dimensions,
        { ...dimension('region_code'), name: 'regionCode', source: { kind: 'column', column: 'region_code' } },
      ],
      relationships: [{
        ...shipments.relationships[0],
        from: 'account_id', to: 'id',
        keys: [{ from: 'account_id', to: 'id' }, { from: 'region_code', to: 'region' }],
      }],
    } as unknown as ProtocolDeploymentDataset;
    const accountShown = { ...composite, dimensions: composite.dimensions.map(d => (
      d.name === 'accountId' ? { ...d, source: { kind: 'column', column: 'account_id' } } : d
    )) } as unknown as ProtocolDeploymentDataset;
    const partial = visibility({
      shipments: { dimensions: ['accountId'], measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    expect(resolveProtocolVisibleDatasetFields(accountShown, datasets, partial)!.relationships.size).toBe(0);
    const both = visibility({
      shipments: { dimensions: ['accountId', 'regionCode'], measures: '*' },
      customers: { dimensions: '*', measures: '*' },
    });
    expect([...resolveProtocolVisibleDatasetFields(accountShown, datasets, both)!.relationships]).toEqual(['customer']);
  });

  it('authorizes measures by name, independently of the dimension they aggregate', () => {
    const policy = visibility({ shipments: { dimensions: ['carrier'], measures: ['freightCost'] } });
    // freightCost = sum(cost) stays visible with cost hidden; see the RFC note on '*'.
    expect([...resolveProtocolVisibleDatasetFields(shipments, datasets, policy)!.measures]).toEqual(['freightCost']);
  });

  it('is not fooled by prototype keys', () => {
    const policy = visibility({});
    const proto = { ...shipments, name: 'constructor' } as unknown as ProtocolDeploymentDataset;
    expect(resolveProtocolVisibleDatasetFields(proto, datasets, policy)).toBeNull();
  });
});
