import { createDatasetClient } from './executor.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateProtocolDatasetContract, type ProtocolDatasetContract } from '@hypequery/protocol';
import { describe, expect, it } from 'vitest';
import { projectAgentSafeCatalog } from './agent-catalog.js';
import { getDatasetCatalog } from './catalog.js';
import { dataset } from './dataset.js';
import { dimension } from './field.js';
import { divide, nullIfZero } from './formulas.js';
import { measure } from './measure.js';
import { buildProtocolDatasetContract } from './protocol-adapter.js';
import { buildProtocolDeploymentContract } from './protocol-deployment-adapter.js';
import {
  rehydrateProtocolDatasets,
  rehydrateProtocolDeploymentContract,
} from './protocol-rehydrate.js';
import { belongsTo } from './relationships.js';
import { eq } from './query-helpers.js';
import { buildDatasetInputSchema } from './semantic-query-schema.js';

function fixture<T>(name: string): T {
  const path = fileURLToPath(new URL(
    `../../../specs/deployment/fixtures/mcp-cloud-v1/${name}`,
    import.meta.url,
  ));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const PUBLIC_ENDPOINT = {
  access: { kind: 'public' },
  tenant: { kind: 'not-required' },
} as const;

/** contract -> catalog -> contract, the identity CORE-15 must preserve. */
function roundTrip(
  contract: ProtocolDatasetContract,
  registry: Record<string, unknown>,
) {
  return buildProtocolDatasetContract(registry[contract.name] as never, {
    endpoint: contract.endpoint,
  });
}

/** Renders each builder call into readable SQL so a plan can be asserted on. */
function renderingBuilder(rows: Record<string, unknown>[] = []) {
  const build = (table: string) => {
    const select: string[] = [];
    const where: string[] = [];
    const groupBy: string[] = [];
    const agg = (fn: string) => (column: string, alias?: string) => {
      select.push(`${fn}(${column}) AS ${alias ?? column}`);
      return builder;
    };
    const builder: Record<string, unknown> = {
      select: (columns: string | string[]) => {
        select.push(...(Array.isArray(columns) ? columns : [columns]));
        return builder;
      },
      sum: agg('SUM'),
      count: agg('COUNT'),
      groupBy: (columns: string | string[]) => {
        groupBy.push(...(Array.isArray(columns) ? columns : [columns]));
        return builder;
      },
      where: (column: string, operator: string, value: unknown) => {
        where.push(`${column} ${operator} ${JSON.stringify(value)}`);
        return builder;
      },
      toSQLWithParams: () => ({
        sql: `SELECT ${select.join(', ')} FROM ${table}`
          + (where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '')
          + (groupBy.length > 0 ? ` GROUP BY ${groupBy.join(', ')}` : ''),
        parameters: [],
      }),
    };
    return new Proxy(builder, {
      get: (target, property: string) => target[property] ?? (() => builder),
    });
  };
  return { table: build, rawQuery: async () => rows };
}

describe('deployment authored and rehydrated parity', () => {
  it('keeps prototype-shaped dataset names as own registry entries', () => {
    const named = dataset('__proto__', {
      source: 'orders',
      dimensions: { id: dimension.number() },
      measures: { orderCount: measure.count('id') },
    });
    const contract = buildProtocolDeploymentContract([named]);
    const registry = rehydrateProtocolDeploymentContract(contract);

    expect(Object.keys(registry)).toEqual(['__proto__']);
    expect(Object.hasOwn(registry, '__proto__')).toBe(true);
    expect(registry.__proto__.name).toBe('__proto__');
  });

  const Orders = dataset('orders', {
    source: 'analytics.orders',
    tenantKey: 'tenant_id',
    timeKey: 'created_at',
    dimensions: {
      status: dimension.string(),
      amount: dimension.number({ column: 'amount_cents', groupable: false }),
      id: dimension.string(),
    },
    measures: {
      revenue: measure.sum('amount', { filters: [eq('status', 'paid')] }),
      orders: measure.count('id'),
      averageOrderValue: measure.derived({
        uses: { revenue: 'revenue', orders: 'orders' },
        formula: ({ revenue, orders }) => divide(revenue, nullIfZero(orders)),
        label: 'Average order value',
      }),
    },
  });
  const endpoint = {
    access: { kind: 'public' },
    tenant: { kind: 'required', mode: 'auto-inject', column: 'tenant_id' },
  } as const;
  const query = {
    dimensions: ['status'],
    measures: ['revenue', 'averageOrderValue'],
    by: 'month',
    orderBy: [{ field: 'averageOrderValue', direction: 'desc' }],
    limit: 5,
    offset: 1,
  } as const;
  const context = { runtime: { tenant: 'tenant_acme' } } as const;

  it('round-trips base and derived definitions without queries', () => {
    const contract = buildProtocolDeploymentContract([Orders], { endpoints: { orders: endpoint } });
    const rebuilt = rehydrateProtocolDeploymentContract(contract);
    const second = buildProtocolDeploymentContract([rebuilt.orders], { endpoints: { orders: endpoint } });

    expect(second).toEqual(contract);
    expect(contract.datasets[0]).not.toHaveProperty('metrics');
    expect(contract).not.toHaveProperty('queries');
    expect(Object.keys(rebuilt.orders.derivedMeasures)).toEqual(['averageOrderValue']);
    expect(getDatasetCatalog(rebuilt.orders).derivedMeasures?.averageOrderValue.label)
      .toBe('Average order value');
    expect(buildDatasetInputSchema(rebuilt.orders).safeParse({
      measures: ['averageOrderValue'],
      orderBy: [{ field: 'averageOrderValue', direction: 'desc' }],
    }).success).toBe(true);
  });

  it('emits identical SQL and results for mixed selections, filtered aggregates and zero denominators', async () => {
    const contract = buildProtocolDeploymentContract([Orders], { endpoints: { orders: endpoint } });
    const rebuilt = rehydrateProtocolDeploymentContract(contract).orders;
    const rows = [{ period: '2026-01-01', status: 'paid', revenue: 100, averageOrderValue: null }];
    const authored = createDatasetClient({ queryBuilder: renderingBuilder(rows) });
    const portable = createDatasetClient({ queryBuilder: renderingBuilder(rows) });
    const localSql = authored.toSQL(Orders, query, context);
    const portableSql = portable.toSQL(rebuilt, query, context);

    expect(portableSql).toBe(localSql);
    expect(localSql).toContain('GROUP BY `period`, `status`');
    expect(localSql).toContain('tenant_id');
    expect(localSql).toContain('NULLIF(`orders`, 0)');
    expect(localSql).toContain('ORDER BY `averageOrderValue` DESC LIMIT 5 OFFSET 1');
    expect(() => portable.toSQL(rebuilt, query)).toThrow(/tenant/i);
    const portableResult = await portable.execute(rebuilt, query, context);
    const authoredResult = await authored.execute(Orders, query, context);
    expect(portableResult.data).toEqual(authoredResult.data);
    expect({ ...portableResult.meta, timingMs: undefined })
      .toEqual({ ...authoredResult.meta, timingMs: undefined });
  });
});


describe('contract-to-catalog rehydration', () => {
  const deployment = {
    datasets: fixture<{ datasets: unknown[] }>('deployment.json').datasets
      .map(item => validateProtocolDatasetContract(item)),
  };

  it('round-trips the vertical-slice fixture to an identical contract', () => {
    const registry = rehydrateProtocolDatasets(deployment.datasets);

    for (const contract of deployment.datasets) {
      expect(roundTrip(contract, registry as never)).toEqual({ ...contract, metrics: [] });
    }
  });

  it('projects the same agent-safe catalog as the contract it was rebuilt from', () => {
    const registry = rehydrateProtocolDatasets(deployment.datasets);

    expect(projectAgentSafeCatalog(registry))
      .toEqual(fixture('expected-safe-catalog.json'));
  });

  it('preserves semantic metadata at every contract level', () => {
    const metadata = { examples: ['example'], synonyms: ['alias'], format: 'currency', unit: 'USD', currency: 'USD', sensitivity: 'internal' as const };
    const source = deployment.datasets.find(item => item.name === 'orders')!;
    const contract = {
      ...source, ...metadata, description: 'Order analytics', owner: 'Finance',
      freshness: { maxAgeSeconds: 300 }, defaults: { dimensions: ['status', 'region'] as typeof source.dimensions[number]['name'][] },
      dimensions: source.dimensions.map(item => ({ ...item, ...metadata })),
      measures: source.measures.map(item => ({ ...item, ...metadata })),
      filters: source.filters.map(item => ({ ...item, ...metadata })),
      metrics: [],
    };
    const registry = rehydrateProtocolDatasets([contract, ...deployment.datasets.filter(item => item.name !== source.name)]);
    expect(roundTrip(contract, registry as never)).toEqual({ ...contract, metrics: [] });
  });

  it('restores the physical mappings execution needs', () => {
    const registry = rehydrateProtocolDatasets(deployment.datasets);
    const catalog = getDatasetCatalog(registry.orders);

    // The whole point of decision 0005: no customer module is loaded, so the
    // contract alone has to carry everything the planner reads.
    expect(catalog.source).toBe('analytics.orders');
    expect(catalog.tenantKey).toBe('tenant_id');
    expect(catalog.timeKey).toBe('createdAt');
    expect(catalog.dimensions.createdAt.column).toBe('created_at');
    expect(catalog.dimensions.orderId.column).toBe('order_id');
    expect(catalog.limits).toEqual({
      maxDimensions: 4, maxMeasures: 2, maxFilters: 3, maxResultSize: 100,
    });
  });

  it('round-trips an authored dataset through the contract unchanged', () => {
    // Broader than the fixture: SQL-backed dimensions, a filtered measure,
    // argMax, percentile, a relationship, and explicit operator lists.
    const Customers = dataset('customers', {
      source: 'analytics.customers',
      dimensions: {
        id: dimension.number({ column: 'customer_id' }),
        country: dimension.string({ column: 'country_code', label: 'Country' }),
      },
    });
    const Orders = dataset('orders', {
      source: 'analytics.orders',
      tenantKey: 'tenant_id',
      timeKey: 'createdAt',
      dimensions: {
        createdAt: dimension.timestamp({ column: 'created_at' }),
        customerId: dimension.number({ column: 'customer_id' }),
        status: dimension.string({ description: 'Order status.' }),
        region: dimension.string({
          sql: 'upper(region_code)',
          dependencies: ['region_code'],
          filterable: false,
        }),
        amount: dimension.number({ column: 'amount_cents', groupable: false }),
      },
      measures: {
        revenue: measure.sum('amount', { label: 'Revenue' }),
        paidRevenue: measure.sum('amount', { filters: [eq('status', 'paid')] }),
        topRegion: measure.argMax('region', 'amount'),
        p95: measure.percentile('amount', 0.95),
      },
      filters: {
        status: { __type: 'filter_definition', field: 'status', operators: ['eq', 'in'] },
      },
      relationships: {
        customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }),
      },
      limits: { maxDimensions: 3, maxResultSize: 500 },
    });

    const contracts = [Customers, Orders].map(instance => buildProtocolDatasetContract(
      instance as never,
      { endpoint: PUBLIC_ENDPOINT as never },
    ));
    const registry = rehydrateProtocolDatasets(contracts);

    for (const contract of contracts) {
      expect(roundTrip(contract, registry as never)).toEqual({ ...contract, metrics: [] });
    }
  });

  it('rewires a relationship onto the rebuilt target', () => {
    const Customers = dataset('customers', {
      source: 'customers',
      dimensions: { id: dimension.number(), country: dimension.string() },
    });
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { id: dimension.number(), customerId: dimension.number() },
      relationships: {
        customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }),
      },
    });
    const contracts = [Orders, Customers].map(instance => buildProtocolDatasetContract(
      instance as never,
      { endpoint: PUBLIC_ENDPOINT as never },
    ));

    const registry = rehydrateProtocolDatasets(contracts);
    const target = registry.orders.relationships.customer.target();

    // Resolved against the rebuilt registry, not the authored instances — and
    // declared before its target, so resolution cannot depend on build order.
    expect(target).toBe(registry.customers);
    expect(getDatasetCatalog(registry.orders).relationships.customer.fields)
      .toEqual(['customer.country', 'customer.id']);
  });

  it('fails closed on a relationship target outside the supplied contract', () => {
    const Customers = dataset('customers', {
      source: 'customers',
      dimensions: { id: dimension.number() },
    });
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { id: dimension.number(), customerId: dimension.number() },
      relationships: {
        customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }),
      },
    });
    const [orders] = [Orders].map(instance => buildProtocolDatasetContract(
      instance as never,
      { endpoint: PUBLIC_ENDPOINT as never },
    ));

    const registry = rehydrateProtocolDatasets([orders]);
    expect(() => registry.orders.relationships.customer.target())
      .toThrow(/is not part of the supplied contract/);
  });
});
