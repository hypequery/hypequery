import { describe, expect, it } from 'vitest';
import { assertDeployable, buildProtocolDeploymentContract, dataset, dimension, measure } from './index.js';
import type { AnyDatasetInstance } from './types.js';

// RFC 0033: field SQL reads only the current row of the dataset's own source.
const REPORTED_SQL = "if(product IN (SELECT product FROM analytics.orders GROUP BY product HAVING sum(amount) > 1000), 'high', 'low')";
const PEEK_SQL = "toString((SELECT groupArray((tenant_id, amount)) FROM analytics.orders WHERE tenant_id != ''))";

function orders(dimensions: Record<string, ReturnType<typeof dimension.string>>, measures = {}) {
  return () => dataset('orders', {
    source: 'analytics.orders',
    tenantKey: 'tenant_id',
    dimensions: { product: dimension.string(), ...dimensions },
    measures: { revenue: measure.sum('amount'), ...measures },
  });
}

/** A built dataset whose field SQL was swapped after `dataset()` checked it. */
function tampered(sql: string, dependencies: string[]): AnyDatasetInstance {
  const built = orders({ tier: dimension.string({ sql: 'upper(product)', dependencies: ['product'] }) })();
  return {
    ...built,
    dimensions: { ...built.dimensions, tier: { ...built.dimensions.tier!, sql, dependencies } },
  } as AnyDatasetInstance;
}

describe('RFC 0033 field SQL at dataset()', () => {
  it('refuses the reported subquery, naming the field and the keyword', () => {
    expect(orders({ tier: dimension.string({ sql: REPORTED_SQL, dependencies: ['product'] }) }))
      .toThrow('Invalid dataset "orders": dimension "tier" sql uses SELECT. Field SQL is an expression over the current row');
  });

  it('refuses a scalar subquery in a measure', () => {
    expect(orders({}, { peek: measure.max('amount', { sql: PEEK_SQL, dependencies: ['tenant_id', 'amount'] }) }))
      .toThrow('measure "peek" sql uses SELECT.');
  });

  it.each([
    ["dictGet('tenants', 'plan', tenant_id)", ['tenant_id'], 'calls dictGet(), which reads outside the current row'],
    ['arrayJoin(tags)', ['tags'], 'calls arrayJoin()'],
    ['product IN (blocked)', ['product', 'blocked'], 'reads a table after IN ("blocked")'],
    ['upper(analytics.users.plan)', ['plan'], 'qualifies a column with "analytics.users"'],
    ['upper(product) || secret', ['product'], 'reads "secret", which its dependencies don\'t declare'],
    ["('x' AS tenant_id)", ['tenant_id'], 'defines an alias ("AS")'],
    ['if(product = ?, 1, 0)', ['product'], 'contains "?"'],
    ['upper(product)\u0001', ['product'], 'contains a control character'],
    ["concat(product, 'x)", ['product'], 'has an unterminated quoted literal'],
    ['upper(product) # note', ['product'], 'contains a comment'],
    ['upper(product) || {name}', ['product'], 'contains "{"'],
    ['upper((product)', ['product'], 'has unbalanced parentheses'],
  ])('refuses %s', (sql, dependencies, message) => {
    expect(orders({ tier: dimension.string({ sql, dependencies }) })).toThrow(message);
  });

  it('keeps row-level field SQL working, with or without dependencies', () => {
    expect(orders({
      tier: dimension.string({ sql: "multiIf(orders.amount > 1000, 'high', amount > 100, 'mid', 'low')", dependencies: ['amount'] }),
      month: dimension.string({ sql: 'toString(toStartOfMonth(analytics.orders.created_at))', dependencies: ['created_at'] }),
      tags: dimension.string({ sql: "arrayStringConcat(arrayMap(x -> upper(x), tags), ',')", dependencies: ['tags'] }),
      geo: dimension.string({ sql: "tupleElement(geo, 'city')" }),
    })).not.toThrow();
  });
});

describe('RFC 0033 field SQL at deployment', () => {
  it('assertDeployable refuses field SQL that bypassed dataset()', () => {
    expect(() => assertDeployable(tampered(REPORTED_SQL, ['product'])))
      .toThrow('orders: dimension "tier" sql uses SELECT.');
  });

  it('buildProtocolDeploymentContract refuses it before producing a contract', () => {
    expect(() => buildProtocolDeploymentContract([tampered(PEEK_SQL, ['tenant_id', 'amount'])]))
      .toThrow('dimension "tier" sql uses SELECT.');
  });

  it('publishes row-level field SQL', () => {
    const contract = buildProtocolDeploymentContract([
      orders({ tier: dimension.string({ sql: "if(orders.amount > 100, 'high', 'low')", dependencies: ['amount'] }) })(),
    ]);
    expect(JSON.stringify(contract)).toContain("if(orders.amount > 100, 'high', 'low')");
  });
});

describe('RFC 0033 tenant-scoped SQL sources at dataset()', () => {
  const source = (sql: string, dependencies: string[]) => ({
    sql, dependencies, columns: { tenant_id: 'string', amount: 'number', all_total: 'number' } as const,
  });
  const define = (sql: string, dependencies: string[], tenantKey?: string) => () => dataset('orders_sql', {
    source: source(sql, dependencies),
    ...(tenantKey === undefined ? {} : { tenantKey }),
    dimensions: { tenant_id: dimension.string() },
    measures: { total: measure.sum('amount') },
  });
  const LEAK = 'SELECT tenant_id, amount, (SELECT sum(amount) FROM analytics.orders) AS all_total FROM analytics.orders';

  it('refuses a scalar subquery in the projection of a tenant-scoped source', () => {
    expect(define(LEAK, ['analytics.orders'], 'tenant_id'))
      .toThrow('source.sql uses SELECT. A tenant-scoped SQL source can\'t use subqueries or CTEs');
  });

  it('accepts the same SQL without tenancy', () => {
    expect(define(LEAK, ['analytics.orders'])).not.toThrow();
  });

  it.each([
    ['a second table in a branch', 'SELECT tenant_id, amount, 0 AS all_total FROM a, b', ['a', 'b'], 'reads more than one table in a branch (,)'],
    ['a function form of IN', 'SELECT tenant_id, amount, 0 AS all_total FROM a WHERE notIn(amount, b)', ['a'], 'reads more than one table in a branch (notIn)'],
    ['a window over every tenant', 'SELECT tenant_id, amount, sum(amount) OVER () AS all_total FROM a', ['a'], 'uses OVER, which computes over or selects among rows of every tenant'],
  ])('refuses %s in a tenant-scoped source', (_name, sql, dependencies, message) => {
    expect(define(sql, dependencies, 'tenant_id')).toThrow(message);
  });

  it('refuses a branch that relabels the tenant', () => {
    expect(define(
      "SELECT tenant_id, amount, 0 AS all_total FROM a UNION ALL SELECT 'tenant-A', amount, 0 FROM b",
      ['a', 'b'],
      'tenant_id',
    )).toThrow('doesn\'t pass "tenant_id" straight through');
  });
});
