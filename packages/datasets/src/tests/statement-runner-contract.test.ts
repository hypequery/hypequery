/**
 * Datasets accepts clickhouse 2.16 and later, and 3.x. 3.0 removed `rawQuery`,
 * `rawStream` and `rawArrowStream`; `datasetStatements` replaces them. Both
 * must send the same statements.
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

/** A clickhouse 2.x factory: whole statements run through the `raw*` methods 3.0 removed. */
function likeClickHouse2({ datasetStatements: run, ...db }: ReturnType<typeof createQueryBuilder>) {
  return { ...db, rawQuery: run.query, rawStream: run.stream, rawArrowStream: run.streamArrow };
}

function setup(shape: (db: ReturnType<typeof createQueryBuilder>) => object, options: { identifierPolicy?: IdentifierPolicy } = {}) {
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

describe('datasets on clickhouse 2.x and 3.x builders', () => {
  it.each(Object.entries(queries))('sends the same statements for a %s query', async (_name, query) => {
    const older = setup(likeClickHouse2);
    const current = setup(db => db);
    for (const { client } of [older, current]) {
      await client.execute(Orders, query as never);
      await client.stream(Orders, query as never);
      await client.streamArrow(Orders, query as never);
    }
    expect(older.calls.map(call => call[0])).toEqual(expect.arrayContaining(['query', 'stream', 'arrow']));
    expect(current.calls).toEqual(older.calls);
  });

  it("plans a dataset's SQL expressions on a builder that enforces identifiers", async () => {
    const query = { dimensions: ['month' as const], measures: ['revenue' as const], orderBy: [{ field: 'month' as const, direction: 'asc' as const }] };
    const plain = setup(db => db, { identifierPolicy: { mode: 'off' } });
    const enforced = setup(db => db);
    const wrapped = setup(db => ({ ...db, table: (name: string) => db.table(name as never) }));
    await plain.client.execute(Orders, query);
    await enforced.client.execute(Orders, query);
    await wrapped.client.execute(Orders, query);
    expect(plain.calls[0]![1]).toContain('toStartOfMonth(created_at)');
    expect(enforced.calls).toEqual(plain.calls);
    expect(wrapped.calls).toEqual(plain.calls);
  });

  it('names what a factory with neither runner is missing', async () => {
    const { client } = setup(db => ({ ...db, datasetStatements: undefined }));
    await expect(client.execute(Orders, queries.derived as never)).rejects.toThrow(/datasetStatements or rawQuery/);
  });
});
