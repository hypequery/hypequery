/**
 * Datasets must run on a query builder without the methods clickhouse 3.0
 * removes (`rawQuery`, `rawStream`, `rawArrowStream`, `toSQLWithParams`) and
 * send exactly what it sends through them today.
 */
import { describe, expect, it, vi } from 'vitest';
import { createQueryBuilder, type IdentifierPolicy } from '../../../clickhouse/src/index.js';
import { dataset } from '../dataset.js';
import { dimension } from '../field.js';
import { measure } from '../measure.js';
import { divide } from '../formulas.js';
import { createDatasetClient } from '../executor.js';
import type { QueryBuilderFactoryInput } from '../query-builder-protocol.js';

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'createdAt',
  dimensions: {
    country: dimension.string(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
    amount: dimension.number(),
    month: dimension.string({ sql: 'toStartOfMonth(created_at)' }),
  },
  measures: {
    revenue: measure.sum('amount'),
    orders: measure.count('amount'),
    average: measure.derived({
      uses: { revenue: 'revenue', orders: 'orders' },
      formula: ({ revenue, orders }) => divide(revenue, orders),
    }),
    trailing: measure.trailing('revenue', { amount: 7, unit: 'day' }),
  },
});

const REMOVED = new Set(['rawQuery', 'rawStream', 'rawArrowStream', 'toSQLWithParams']);

/** Hides the removed methods from callers, on the factory and every builder it returns. */
function withoutRemovedMethods<T extends object>(target: T): T {
  return new Proxy(target, {
    get(object, property) {
      if (REMOVED.has(String(property))) return undefined;
      const value = Reflect.get(object, property, object) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = (value as (...a: unknown[]) => unknown).apply(object, args);
        return result && typeof result === 'object' && 'toSQLWithPlaceholders' in result
          ? withoutRemovedMethods(result) : result;
      };
    },
    has: (object, property) => !REMOVED.has(String(property)) && Reflect.has(object, property),
  });
}

function setup(shape: (db: object) => object, options: { identifierPolicy?: IdentifierPolicy } = {}) {
  const calls: [string, string, unknown[]][] = [];
  const record = (kind: string) => vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push([kind, sql, params]);
    return kind === 'query' ? [] : new ReadableStream();
  });
  const db = createQueryBuilder({
    ...options,
    adapter: {
      name: 'recording',
      query: record('query') as never,
      stream: record('stream') as never,
      streamArrow: record('arrow') as never,
    },
  });
  const client = createDatasetClient({ queryBuilder: shape(db) as QueryBuilderFactoryInput });
  return { client, calls };
}

const filters = [{ field: 'country', operator: 'in' as const, value: ['ES', "O'B"] }];
const range = [
  { field: 'createdAt', operator: 'gte' as const, value: '2026-01-01' },
  { field: 'createdAt', operator: 'lt' as const, value: '2026-02-01' },
];
const queries = {
  aggregate: { dimensions: ['country' as const], measures: ['revenue' as const], filters, limit: 5 },
  derived: { dimensions: ['country' as const], measures: ['average' as const], filters },
  time: { measures: ['trailing' as const], by: 'day' as const, filters: [...filters, ...range] },
};

describe('datasets on a builder without the methods clickhouse 3.0 removes', () => {
  it.each(Object.entries(queries))('sends the same statements for a %s query', async (_name, query) => {
    const today = setup(db => ({ ...db, datasetStatements: undefined }));
    const next = setup(withoutRemovedMethods);
    for (const { client } of [today, next]) {
      await client.execute(Orders, query as never);
      await client.stream(Orders, query as never);
      await client.streamArrow(Orders, query as never);
    }
    expect(today.calls.map(call => call[0])).toEqual(expect.arrayContaining(['query', 'stream', 'arrow']));
    expect(next.calls).toEqual(today.calls);
  });

  it("plans a dataset's SQL expressions on a builder that enforces identifiers", async () => {
    const query = { dimensions: ['month' as const], measures: ['revenue' as const], orderBy: [{ field: 'month' as const, direction: 'asc' as const }] };
    const plain = setup(db => db);
    const enforced = setup(db => db, { identifierPolicy: { mode: 'enforce' } });
    await plain.client.execute(Orders, query);
    await enforced.client.execute(Orders, query);
    expect(plain.calls[0]![1]).toContain('toStartOfMonth(created_at)');
    expect(enforced.calls).toEqual(plain.calls);
  });

  it('names what a factory with neither runner is missing', async () => {
    const { client } = setup(db => ({ ...db, datasetStatements: undefined, rawQuery: undefined }));
    await expect(client.execute(Orders, queries.derived as never)).rejects.toThrow(/datasetStatements or rawQuery/);
  });
});
