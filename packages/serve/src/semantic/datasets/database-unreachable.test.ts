import { describe, expect, it, vi } from 'vitest';
import { dataset, dimension, measure, type QueryBuilderFactoryLike, type QueryBuilderLike } from '@hypequery/datasets';
import { createAPI } from '../../server/create-api.js';
import type { ServeRequest } from '../../types.js';

const Orders = dataset('orders', {
  source: 'orders',
  dimensions: { country: dimension.string() },
  measures: { orders: measure.count('id') },
});

/** A factory whose every query fails with *error*. */
function failingBuilder(error: unknown): QueryBuilderFactoryLike {
  const fail = () => Promise.reject(error);
  const builder: QueryBuilderLike = new Proxy({} as QueryBuilderLike, {
    get: (_target, name) => {
      if (name === 'then') return undefined;
      if (name === 'execute' || name === 'stream') return fail;
      if (name === 'toSQLWithParams') return () => ({ sql: 'SELECT 1', parameters: [] });
      return () => builder;
    },
  });
  return { table: () => builder, rawQuery: fail, rawStream: fail };
}

const refused = () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:8123'), { code: 'ECONNREFUSED' });
const request = (path: string, headers: Record<string, string> = {}): ServeRequest => ({
  method: 'POST', path, query: {}, headers, body: { dimensions: ['country'], measures: ['orders'] },
});

function api(error: unknown, onError = vi.fn()) {
  return createAPI({
    queryBuilder: failingBuilder(error),
    datasets: { orders: Orders },
    queries: { proxy: { query: async () => { throw error; } } },
    hooks: { onError },
  });
}

describe('a database that cannot be reached', () => {
  it.each([
    ['a socket error', refused()],
    ['a wrapped socket error', new Error('query failed', { cause: refused() })],
    ['a HypequeryError', Object.assign(new Error('down'), { code: 'CONNECTION_FAILED' })],
    ['a Postgres connection exception', Object.assign(new Error('down'), { code: '08006' })],
    ['a connection node-postgres lost', new Error('Connection terminated unexpectedly')],
    ['a pool that could not connect', new Error('timeout exceeded when trying to connect')],
  ])('answers 503 DATABASE_UNREACHABLE for %s, without its details', async (_name, error) => {
    const onError = vi.fn();
    const response = await api(error, onError).handler(request('/api/analytics/datasets/orders/query'));
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: { type: 'DATABASE_UNREACHABLE', message: 'The database could not be reached.' } });
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ error }));
  });

  it('keeps 500 for a query the database rejected', async () => {
    const response = await api(Object.assign(new Error('Unknown column'), { code: '47' }))
      .handler(request('/api/analytics/datasets/orders/query'));
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ error: { type: 'INTERNAL_SERVER_ERROR' } });
  });

  it("does not blame the database for a handler's own socket error", async () => {
    const response = await api(refused()).handler({ ...request('/api/analytics/queries/proxy'), method: 'GET', body: undefined });
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ error: { type: 'INTERNAL_SERVER_ERROR' } });
  });
});
