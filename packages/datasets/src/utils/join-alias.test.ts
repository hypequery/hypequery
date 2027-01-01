import { describe, expect, it } from 'vitest';
import { createQueryBuilder } from '../../../clickhouse/src/index.js';
import { dataset } from '../dataset.js';
import { createDatasetClient } from '../executor.js';
import { dimension } from '../field.js';
import { measure } from '../measure.js';
import { belongsTo } from '../relationships.js';

const Customers = dataset('customers', {
  source: 'customers',
  tenantKey: 'tenant_id',
  dimensions: { id: dimension.number(), country: dimension.string() },
  measures: { customers: measure.countDistinct('id') },
});

const client = createDatasetClient({ queryBuilder: createQueryBuilder({ host: 'http://localhost:8123' }) });

/** SQL that uses the alias everywhere it can appear. */
function sqlFor(relationship: string): string {
  const Orders = dataset('orders', {
    source: 'orders',
    tenantKey: 'tenant_id',
    dimensions: { amount: dimension.number() },
    measures: { revenue: measure.sum('amount') },
    relationships: { [relationship]: belongsTo(() => Customers, { from: 'customer_id', to: 'id' }) },
  });
  const country = `${relationship}.country`;
  return client.toSQL(Orders, {
    dimensions: [country], measures: ['revenue', `${relationship}.customers`],
    filters: [{ field: country, operator: 'eq', value: 'DE' }],
    orderBy: [{ field: country, direction: 'asc' }],
  } as never, { runtime: { tenant: { id: 'acme' } } } as never);
}

describe('join aliases on ClickHouse', () => {
  it.each(['all', 'distinct', 'not', 'null', 'true', 'false', 'inf', 'nan', 'ALL'])('quotes %s, which it would misread, everywhere', name => {
    const sql = sqlFor(name);
    expect(sql).toContain(`) AS \`${name}\` ON orders.customer_id = \`${name}\`.id AND \`${name}\`.tenant_id = ?`);
    expect(sql).not.toMatch(new RegExp(`(^|[^\`.\\w])${name}\\.`));
  });

  it.each(['customer', 'order', 'user', 'select'])('leaves %s bare', name => {
    expect(sqlFor(name)).toContain(`) AS ${name} ON orders.customer_id = ${name}.id AND ${name}.tenant_id = ?`);
  });
});
