import { describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../clickhouse/src/index.js';
import { dataset } from '../dataset.js';
import { createDatasetClient } from '../executor.js';
import { dimension } from '../field.js';
import { measure } from '../measure.js';
import { eq } from '../query-helpers.js';
import { belongsTo } from '../relationships.js';

const Customers = dataset('customers', {
  source: 'shop.customers',
  tenantKey: 'tenant_id',
  dimensions: { id: dimension.number(), country: dimension.string(), isTest: dimension.boolean({ column: 'is_test' }) },
});

/** Orders whose revenue, and optionally a dimension, is authored SQL. */
function orders(sql: string, options: { relationship?: string; source?: string } = {}) {
  return dataset('orders', {
    source: options.source ?? 'shop.orders',
    tenantKey: 'tenant_id',
    timeKey: 'createdAt',
    dimensions: {
      createdAt: dimension.timestamp({ column: 'created_at' }),
      net: dimension.number({ sql }),
    },
    measures: {
      revenue: measure.sum('net', { sql }),
      realRevenue: measure.sum('net', { sql, filters: [eq(`${options.relationship ?? 'customer'}.isTest`, false)] }),
      runningRevenue: measure.cumulative('realRevenue'),
    },
    relationships: {
      [options.relationship ?? 'customer']: belongsTo(() => Customers, { from: 'customer_id', to: 'id' }),
    },
  });
}

const client = createDatasetClient({ queryBuilder: createQueryBuilder({ host: 'http://localhost:8123' }) });
const context = { runtime: { tenant: { id: 'acme' } } };
const toSQL = (ds: ReturnType<typeof orders>, query: object) => client.toSQL(ds, query as never, context as never);

const QUALIFIED = 'orders.subtotal - orders.discount';

describe('field SQL under relationship joins', () => {
  it('runs a qualified measure beside a joined dimension, with both tables still tenant-scoped', () => {
    const sql = toSQL(orders(QUALIFIED), { dimensions: ['customer.country'], measures: ['revenue'] });
    expect(sql).toContain(`SUM(${QUALIFIED}) AS \`revenue\``);
    expect(sql).toContain('customer.tenant_id = ?');
    expect(sql).toContain('WHERE shop.orders.tenant_id = ?');
  });

  it('runs a qualified measure with a fixed filter on the relationship', () => {
    expect(toSQL(orders(QUALIFIED), { measures: ['realRevenue'] }))
      .toContain(`SUM(if((if(isNotNull(customer._hq_match), customer.is_test, NULL) = 0), ${QUALIFIED}, 0)) AS \`realRevenue\``);
  });

  it('runs a qualified dimension beside a join', () => {
    expect(toSQL(orders(QUALIFIED), { dimensions: ['net', 'customer.country'], measures: [] }))
      .toContain(`${QUALIFIED} AS \`net\``);
  });

  it('runs a qualified measure inside a time measure', () => {
    expect(toSQL(orders(QUALIFIED), {
      by: 'day', measures: ['runningRevenue'],
      filters: [{ field: 'createdAt', operator: 'between', value: ['2026-01-01', '2026-01-31'] }],
    })).toContain(QUALIFIED);
  });

  it.each([
    'shop.orders.subtotal * 2',
    "CASE WHEN orders.status = 'paid' THEN orders.subtotal ELSE 0 END",
    'arraySum(arrayMap(x -> x * orders.rate, orders.amounts))',
  ])('accepts %s', sql => {
    expect(toSQL(orders(sql), { dimensions: ['customer.country'], measures: ['revenue'] })).toContain(sql);
  });

  it.each([
    ['subtotal - orders.discount', '"subtotal"'],
    ['orders.subtotal - discount - tax', '"discount", "tax"'],
    ['orders.subtotal * hour', '"hour"'],
  ])('refuses %s and names the bare columns', (sql, names) => {
    for (const query of [
      { dimensions: ['customer.country'], measures: ['revenue'] },
      { measures: ['realRevenue'] },
    ]) {
      expect(() => toSQL(orders(sql), query)).toThrow(`reads ${names} without a table name`);
    }
    expect(() => toSQL(orders(sql), { dimensions: ['net', 'customer.country'], measures: [] }))
      .toThrow(`SQL-backed dimension "net" cannot be combined with relationship joins`);
    // Nothing is joined, so nothing can collide.
    expect(toSQL(orders(sql), { measures: ['revenue'] })).toContain(sql);
  });

  it.each(['shop', 'Orders'])('refuses a qualifier that is also the joined relationship %s', relationship => {
    expect(() => toSQL(orders('shop.orders.subtotal', { relationship }), {
      dimensions: [`${relationship}.country`], measures: ['revenue'],
    })).toThrow(`also the name of the joined relationship "${relationship}"`);
  });
});
