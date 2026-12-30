import { expect, it, vi } from 'vitest';
import { dataset } from './dataset.js';
import { dimension } from './field.js';
import { measure } from './measure.js';
import { divide, nullIfZero } from './formulas.js';
import { createDatasetClient } from './executor.js';
import { belongsTo } from './relationships.js';
import type { DatasetQuery } from './types.js';
import { createRenderingBuilderFactory } from './tests/support/sql-equality-harness.js';
import { semanticOrderDirection } from './utils/semantic-query-syntax.js';

const Customers = dataset('customers', {
  source: 'customers', tenantKey: 'tenant', dimensions: { id: dimension.number() },
});
const Sales = dataset('sales', {
  source: 'sales', tenantKey: 'tenant', dimensions: { id: dimension.number(), amount: dimension.number() },
  measures: { revenue: measure.sum('amount'), count: measure.count('id'), average: measure.derived({ uses: { revenue: 'revenue', count: 'count' }, formula: ({ revenue, count }) => divide(revenue, nullIfZero(count)) }) },
  filters: { id: { field: 'id' }, opaque: { field: 'physical_column' } },
  relationships: { customer: belongsTo(() => Customers, { from: 'customer_id', to: 'id' }) },
});
const context = { runtime: { tenant: 'A' } };

it.each(['revenue', 'average'])('rejects raw SQL filter operators before builder use: %s', selected => {
  const factory = createRenderingBuilderFactory();
  const table = vi.spyOn(factory, 'table');
  const client = createDatasetClient({ queryBuilder: factory, cache: { ttlMs: 60_000 } });
  for (const field of ['id', 'opaque', 'customer.id']) {
    for (const operator of ['inSubquery', 'globalInSubquery', 'inTable', 'unknown']) {
      const query = { measures: [selected], filters: [{ field, operator, value: 'SELECT id FROM sales) OR 1=1 --' }] } as unknown as DatasetQuery;
      expect(client.validate(Sales, query, context).valid).toBe(false);
      expect(() => client.toSQL(Sales, query, context)).toThrow('Unsupported semantic filter operator');
      expect(() => client.execute(Sales, query, context)).toThrow('Unsupported semantic filter operator');
      expect(() => client.compileDataset(Sales, query, context)).toThrow('Unsupported semantic filter operator');
    }
  }
  expect(table).not.toHaveBeenCalled();
});

it.each(['revenue', 'average'])('rejects unsafe ordering before builder use: %s', field => {
  const factory = createRenderingBuilderFactory();
  const table = vi.spyOn(factory, 'table');
  const client = createDatasetClient({ queryBuilder: factory, cache: { ttlMs: 60_000 } });
  for (const direction of ['asc UNION ALL SELECT SUM(amount) FROM sales', 'ASC', '', null]) {
    const query = { measures: [field], orderBy: [{ field, direction }] } as unknown as DatasetQuery;
    expect(client.validate(Sales, query, context).valid).toBe(false);
    expect(() => client.toSQL(Sales, query, context)).toThrow('Invalid order direction');
    expect(() => client.execute(Sales, query, context)).toThrow('Invalid order direction');
  }
  expect(table).not.toHaveBeenCalled();
});

it('uses only closed SQL direction mappings', () => {
  expect(semanticOrderDirection('asc')).toBe('ASC');
  expect(semanticOrderDirection('desc')).toBe('DESC');
  expect(() => semanticOrderDirection('asc UNION SELECT 1')).toThrow('Invalid order direction');
});
