/**
 * The gate for decision 0005.
 *
 * Portable native execution is only safe if a catalog rebuilt from a deployment
 * contract plans exactly the same SQL as the catalog it was built from. If a
 * case in this corpus cannot be made byte-identical, that surface is excluded
 * from portable execution — `CORE-12` must reject it with an explicit
 * unsupported-capability error — rather than being documented and accepted.
 *
 * Test-only. The corpus is generated rather than hand-listed so the axes the
 * decision names (dimension subsets, measure combinations, filter operators,
 * time grains, ordering, pagination, joins, tenant predicates) are covered
 * combinatorially instead of by example.
 *
 * Each case is compared on the SQL it compiles to *or* the refusal it produces:
 * a rebuilt catalog that accepts a query the authored one rejects has diverged
 * just as surely as one that emits different SQL.
 */

import { describe, expect, it } from 'vitest';
import { dataset } from './dataset.js';
import { createDatasetClient } from './executor.js';
import { dimension } from './field.js';
import { measure } from './measure.js';
import { buildProtocolDeploymentContract } from './protocol-deployment-adapter.js';
import { rehydrateProtocolDatasets } from './protocol-rehydrate.js';
import { add, ceil, coalesce, divide, floor, multiply, nullIfZero, round, subtract } from './formulas.js';
import { eq } from './query-helpers.js';
import { belongsTo } from './relationships.js';
import type { TimeGrain } from './types.js';
import { createRenderingBuilderFactory, subsets } from './tests/support/sql-equality-harness.js';

// ---------------------------------------------------------------------------
// A model exercising every contract feature portable execution must preserve.
// ---------------------------------------------------------------------------

const Customers = dataset('customers', {
  source: 'analytics.customers',
  tenantKey: 'tenant_id',
  dimensions: {
    id: dimension.number({ column: 'customer_id' }),
    country: dimension.string({ column: 'country_code', label: 'Country' }),
    tier: dimension.string(),
  },
});

const Orders = dataset('orders', {
  source: 'analytics.orders',
  tenantKey: 'tenant_id',
  timeKey: 'createdAt',
  dimensions: {
    createdAt: dimension.timestamp({ column: 'created_at' }),
    customerId: dimension.number({ column: 'customer_id' }),
    status: dimension.string(),
    region: dimension.string({ sql: 'upper(region_code)', dependencies: ['region_code'] }),
    channel: dimension.string({ column: 'channel_code' }),
    amount: dimension.number({ column: 'amount_cents', groupable: false }),
    units: dimension.number({ column: 'unit_count', groupable: false }),
  },
  measures: {
    revenue: measure.sum('amount', { label: 'Revenue' }),
    orderCount: measure.count('status'),
    uniqueCustomers: measure.countDistinct('customerId'),
    avgAmount: measure.avg('amount'),
    minAmount: measure.min('amount'),
    maxAmount: measure.max('amount'),
    paidRevenue: measure.sum('amount', { filters: [eq('status', 'paid')] }),
    // And/or/not fixed filters publish as `logical` expressions and must
    // rebuild to the same conditional aggregate.
    settledRevenue: measure.sum('amount', { filters: [{ or: [eq('status', 'paid'), eq('status', 'refunded')] }] }),
    largePaidUnits: measure.sum('units', {
      filters: [{ and: [eq('status', 'paid'), { field: 'amount', operator: 'gt', value: 100 }] }, eq('channel', 'web')],
    }),
    unrefundedOrders: measure.count('status', { filters: [{ not: { or: [eq('status', 'refunded'), { field: 'region', operator: 'isNull' }] } }] }),
    topRegion: measure.argMax('region', 'amount'),
    bottomRegion: measure.argMin('region', 'amount'),
    p95Amount: measure.percentile('amount', 0.95),
    amountStddev: measure.stddev('amount'),
    amountVariance: measure.variance('amount'),
    // A SQL-overriding measure on its own field: sharing `amount` with
    // `revenue` would make the two indistinguishable in the contract, which
    // rehydration correctly refuses rather than guesses at.
    rawUnits: measure.sum('units', { sql: 'sum(unit_count) / 2', dependencies: ['unit_count'] }),
    // K-17: a fixed filter on a to-one relationship's field, which joins the
    // relationship although the query never names it. Kept out of the
    // combinatorial measure axis (a join refuses the SQL-backed `region`
    // inputs), and covered by the join, tenant and derived cases instead.
    goldRevenue: measure.sum('amount', { filters: [eq('customer.tier', 'gold')] }),
    // Every formula helper, so no rendering rule is covered only by inspection:
    // division guarded against zero, rounding to a literal precision, a coalesce
    // fallback, the three remaining arithmetic operators, and both truncations.
    goldShare: measure.derived({
      uses: { gold: 'goldRevenue', revenue: 'revenue' },
      formula: ({ gold, revenue }) => divide(gold, nullIfZero(revenue)),
    }),
    averageOrderValue: measure.derived({
      uses: { revenue: 'revenue', orders: 'orderCount' },
      formula: ({ revenue, orders }) => divide(revenue, nullIfZero(orders)),
    }),
    roundedAov: measure.derived({
      uses: { revenue: 'revenue', orders: 'orderCount' },
      formula: ({ revenue, orders }) => round(divide(revenue, nullIfZero(orders)), 2),
    }),
    safeAov: measure.derived({
      uses: { revenue: 'revenue', orders: 'orderCount' },
      formula: ({ revenue, orders }) => coalesce(divide(revenue, nullIfZero(orders)), 0),
    }),
    revenuePerUnit: measure.derived({
      uses: { revenue: 'revenue', average: 'avgAmount', orders: 'orderCount' },
      formula: ({ revenue, average, orders }) => floor(
        multiply(add(revenue, subtract(average, orders)), divide(revenue, nullIfZero(average))),
      ),
    }),
    ceilingAov: measure.derived({
      uses: { revenue: 'revenue', orders: 'orderCount' },
      formula: ({ revenue, orders }) => ceil(divide(revenue, nullIfZero(orders))),
    }),
  },
  filters: {
    status: { __type: 'filter_definition', field: 'status', operators: ['eq', 'neq', 'in', 'notIn', 'like'] },
    createdAt: { __type: 'filter_definition', field: 'createdAt', operators: ['gt', 'gte', 'lt', 'lte', 'between'] },
    region: { __type: 'filter_definition', field: 'region', operators: ['eq', 'in'] },
  },
  relationships: {
    customer: belongsTo(() => Customers, { from: 'customerId', to: 'id' }),
  },
  limits: { maxDimensions: 6, maxMeasures: 8, maxFilters: 6, maxResultSize: 5_000 },
});



// The inputs a derived metric combines. These are refs, not published metrics:
// their aliases in `uses` become the column names of the intermediate
// aggregate, which is exactly what the contract has to carry to rebuild the
// same SQL rather than merely the same number.
// The deployment contract carries derived measures; the bare dataset contract does not.
const contracts = buildProtocolDeploymentContract([Customers, Orders]).datasets;

const rehydrated = rehydrateProtocolDatasets(contracts);

const authoredClient = createDatasetClient({ queryBuilder: createRenderingBuilderFactory() });
const rehydratedClient = createDatasetClient({ queryBuilder: createRenderingBuilderFactory() });

// ---------------------------------------------------------------------------
// Corpus
// ---------------------------------------------------------------------------

const GRAINS: TimeGrain[] = ['day', 'week', 'month', 'quarter', 'year'];
const GROUPABLE = ['createdAt', 'customerId', 'status', 'region', 'channel'];
const DERIVED = Object.keys(Orders.derivedMeasures);
const MEASURES = Object.keys(Orders.measures).filter(name => name !== 'goldRevenue' && !DERIVED.includes(name));
const TENANTS = [
  { label: 'single tenant', runtime: 'acme' },
  { label: 'tenant object', runtime: { id: 'acme' } },
  { label: 'tenant list', runtime: { in: ['acme', 'globex'] } },
  { label: 'all tenants', runtime: { scope: 'all' as const } },
];

interface Case {
  readonly name: string;
  readonly query: Record<string, unknown>;
  readonly tenant?: unknown;
}

function corpus(): Case[] {
  const cases: Case[] = [];

  // Dimension subsets, every size, against a fixed measure.
  for (let size = 1; size <= GROUPABLE.length; size++) {
    for (const dimensions of subsets(GROUPABLE, size)) {
      cases.push({
        name: `dimensions ${dimensions.join('+')}`,
        query: { dimensions, measures: ['revenue'] },
      });
    }
  }

  // Every measure alone, then pairs, so aggregation rendering is covered.
  for (const name of MEASURES) {
    cases.push({ name: `measure ${name}`, query: { dimensions: ['status'], measures: [name] } });
  }
  for (const pair of subsets(MEASURES, 2)) {
    cases.push({ name: `measures ${pair.join('+')}`, query: { dimensions: ['status'], measures: pair } });
  }

  // Every declared filter operator against a compatible value.
  const filterValues: Record<string, unknown[]> = {
    eq: ['paid'], neq: ['refunded'], in: [['paid', 'pending']], notIn: [['refunded']],
    like: ['pa%'], gt: ['2026-01-01'], gte: ['2026-01-01'], lt: ['2026-02-01'],
    lte: ['2026-02-01'], between: [['2026-01-01', '2026-02-01']],
  };
  for (const [field, definition] of Object.entries(Orders.filters)) {
    for (const operator of definition.operators ?? []) {
      for (const value of filterValues[operator] ?? []) {
        cases.push({
          name: `filter ${field} ${operator}`,
          query: {
            dimensions: ['status'],
            measures: ['revenue'],
            filters: [{ field, operator, value }],
          },
        });
      }
    }
  }

  // Time grains.
  for (const grain of GRAINS) {
    cases.push({ name: `grain ${grain}`, query: { measures: ['revenue'], by: grain } });
    cases.push({
      name: `grain ${grain} with dimension`,
      query: { dimensions: ['status'], measures: ['revenue'], by: grain },
    });
  }

  // Ordering, both directions, over dimensions and measures.
  for (const field of ['status', 'revenue', 'period']) {
    for (const direction of ['asc', 'desc'] as const) {
      cases.push({
        name: `order ${field} ${direction}`,
        query: {
          dimensions: ['status'],
          measures: ['revenue'],
          ...(field === 'period' ? { by: 'month' as TimeGrain } : {}),
          orderBy: [{ field, direction }],
        },
      });
    }
  }

  // Pagination.
  for (const [limit, offset] of [[10, 0], [50, 50], [1, 999], [5_000, 0]]) {
    cases.push({
      name: `page limit=${limit} offset=${offset}`,
      query: { dimensions: ['status'], measures: ['revenue'], limit, offset },
    });
  }

  // Joins over the to-one relationship, including a joined filter and ordering.
  cases.push(
    { name: 'join dimension', query: { dimensions: ['customer.country'], measures: ['revenue'] } },
    {
      name: 'join with local dimension',
      query: { dimensions: ['status', 'customer.tier'], measures: ['revenue'] },
    },
    {
      name: 'join filtered',
      query: {
        dimensions: ['customer.country'],
        measures: ['revenue'],
        filters: [{ field: 'customer.country', operator: 'eq', value: 'GB' }],
      },
    },
    {
      name: 'join ordered',
      query: {
        dimensions: ['customer.country'],
        measures: ['revenue'],
        orderBy: [{ field: 'customer.country', direction: 'desc' }],
      },
    },
    // K-17: only the measure's fixed filter names the relationship.
    { name: 'join from a measure filter', query: { dimensions: ['status'], measures: ['goldRevenue'] } },
    {
      name: 'join from a measure filter beside plain measures',
      query: { dimensions: ['status'], measures: ['revenue', 'goldRevenue', 'paidRevenue'] },
    },
    {
      name: 'join from a measure filter and a joined dimension',
      query: { dimensions: ['customer.country'], measures: ['goldRevenue'], by: 'month' },
    },
  );

  // Tenant predicates, including the joined-tenant case.
  for (const tenant of TENANTS) {
    cases.push({
      name: `tenant ${tenant.label}`,
      query: { dimensions: ['status'], measures: ['revenue'] },
      tenant: tenant.runtime,
    });
    cases.push({
      name: `tenant ${tenant.label} over a join`,
      query: { dimensions: ['customer.country'], measures: ['revenue'] },
      tenant: tenant.runtime,
    });
    cases.push({
      name: `tenant ${tenant.label} over a measure-filter join`,
      query: { dimensions: ['status'], measures: ['goldRevenue'] },
      tenant: tenant.runtime,
    });
  }

  // Derived measures, including one whose input has a fixed relationship filter.
  for (const name of DERIVED) {
    cases.push({ name: `derived ${name}`, query: { measures: [name] } });
    cases.push({ name: `derived ${name} grouped`, query: { dimensions: ['status'], measures: [name] } });
    for (const grain of GRAINS) {
      cases.push({ name: `derived ${name} by ${grain}`, query: { by: grain, measures: [name] } });
    }
    cases.push({
      name: `derived ${name} filtered and paged`,
      query: {
        dimensions: ['status'],
        measures: [name],
        filters: [{ field: 'status', operator: 'eq', value: 'paid' }],
        limit: 25,
        offset: 5,
      },
    });
  }

  return cases;
}

const CASES = corpus();

/** Compile supported cases to SQL; only explicitly declared refusals may throw. */
function compile(
  client: ReturnType<typeof createDatasetClient>,
  target: unknown,
  testCase: Case,
): string {
  // Both datasets are tenant-scoped and correctly refuse to compile without a
  // tenant, so every case carries one; the tenant axis varies it explicitly.
  return `SQL ${client.toSQL(
    target as never,
    testCase.query as never,
    { runtime: { tenant: (testCase.tenant ?? 'acme') as never } },
  )}`;
}

describe('rehydrated catalogs emit byte-identical SQL', () => {
  it('covers every axis decision 0005 names', () => {
    // Guards the corpus itself: a refactor that silently dropped an axis would
    // otherwise leave this suite passing on a fraction of the surface.
    const names = CASES.map(entry => entry.name);
    for (const axis of ['dimensions ', 'measure ', 'filter ', 'grain ', 'order ', 'page ', 'join ', 'tenant ', 'derived ']) {
      expect(names.filter(name => name.startsWith(axis)).length).toBeGreaterThan(0);
    }
    expect(names.filter(name => name.startsWith('dimensions '))).toHaveLength(2 ** GROUPABLE.length - 1);
    expect(names.filter(name => name.startsWith('measures '))).toHaveLength(MEASURES.length * (MEASURES.length - 1) / 2);
    expect(DERIVED).toHaveLength(6);
    expect(CASES.length).toBeGreaterThan(120);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(CASES)('$name', testCase => {
    const authoredSql = compile(authoredClient, Orders, testCase);
    const rehydratedSql = compile(rehydratedClient, rehydrated.orders, testCase);

    expect(authoredSql.startsWith('SQL ')).toBe(true);
    expect(rehydratedSql).toBe(authoredSql);
  });

  it('compiles real SQL rather than an empty string', () => {
    // A harness that compared two empty strings would pass every case above.
    const sql = compile(authoredClient, Orders, {
      name: 'sanity',
      query: { dimensions: ['status', 'customer.country'], measures: ['revenue'], limit: 10 },
      tenant: 'acme',
    });

    expect(sql.startsWith('SQL ')).toBe(true);
    expect(sql).toContain('FROM analytics.orders');
    expect(sql).toContain('SUM(');
    expect(sql).toContain('JOIN');
    expect(sql).toContain('tenant_id');
    expect(sql).toContain('LIMIT 10');
  });

  it('joins for a measure filter on a relationship field (K-17)', () => {
    const testCase = CASES.find(entry => entry.name === 'join from a measure filter')!;
    for (const [client, target] of [[authoredClient, Orders], [rehydratedClient, rehydrated.orders]] as const) {
      const sql = compile(client, target, testCase);
      expect(sql).toContain('LEFT ANY JOIN');
      expect(sql).toContain('if(isNotNull(customer._hq_match), customer.tier, NULL)');
    }
  });


});
