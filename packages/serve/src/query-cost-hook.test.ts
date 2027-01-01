import { describe, expect, it, vi } from 'vitest';
import { dataset, dimension, measure } from '@hypequery/datasets';
import type { QueryBuilderFactoryLike, StatementOptions } from '@hypequery/datasets';
import { createAPI } from './server/create-api.js';
import type { QueryCostEvent, ServeRequest } from './types.js';

const orders = dataset('orders', {
  source: 'orders', tenantKey: 'tenant_id',
  dimensions: { country: dimension.string() }, measures: { total: measure.count('id') },
});

function costedBuilder() {
  const options: Array<StatementOptions | undefined> = [];
  const builder: any = new Proxy({}, {
    get: (_, method) => {
      if (method === 'then') return undefined;
      if (method === 'toSQLWithParams') return () => ({ sql: 'SELECT 1', parameters: [] });
      if (method === 'execute') return async (given?: StatementOptions) => {
        options.push(given);
        given?.onStatistics?.({ readRows: 100, readBytes: 800, queryId: 'q1' });
        return [{ country: 'ES', total: 1 }];
      };
      return () => builder;
    },
  });
  return { options, queryBuilder: { table: () => builder, rawQuery: async () => [] } as unknown as QueryBuilderFactoryLike };
}

function setup(config: { hook?: (event: QueryCostEvent) => void; trustedDiagnostics?: boolean; cache?: number } = {}) {
  const { options, queryBuilder } = costedBuilder();
  const api = createAPI({
    basePath: '',
    queryBuilder,
    auth: async () => ({ userId: 'u1', tenantId: 'acme' }),
    tenant: { extract: (auth: any) => auth.tenantId },
    datasets: { orders: { dataset: orders, trustedDiagnostics: config.trustedDiagnostics, cache: config.cache } },
    ...(config.hook ? { hooks: { onQueryCost: config.hook } } : {}),
  } as any);
  const request = (): ServeRequest => ({
    method: 'POST', path: '/datasets/orders/query', query: {},
    headers: { 'content-type': 'application/json', 'x-include-meta': 'true' },
    body: { dimensions: ['country'], measures: ['total'] },
  });
  return { api, options, request };
}

describe('onQueryCost', () => {
  it('reports each query with its request, dataset and tenant, and tells the caller nothing', async () => {
    const hook = vi.fn<(event: QueryCostEvent) => void>();
    const { api, request } = setup({ hook, cache: 60_000 });
    const responses = [await api.handler(request()), await api.handler(request())];

    expect(responses.map(response => response.status)).toEqual([200, 200]);
    expect(JSON.stringify(responses.map(response => response.body))).not.toMatch(/cost|readRows|acme/);
    expect(hook.mock.calls.map(([event]) => event.cost)).toEqual([
      { dataset: 'orders', tenant: 'acme', cached: false, statements: 1, readRows: 100, readBytes: 800, queryIds: ['q1'] },
      { dataset: 'orders', tenant: 'acme', cached: true },
    ]);
    const [event] = hook.mock.calls[0]!;
    expect(event).toMatchObject({ metadata: { path: '/datasets/orders/query' }, auth: { userId: 'u1' } });
    expect(event.requestId).toEqual(expect.any(String));
  });

  it('does not measure without the hook', async () => {
    const { api, options, request } = setup();
    expect(((await api.handler(request())).body as any).meta).not.toHaveProperty('cost');
    expect(options[0]).not.toHaveProperty('onStatistics');
  });

  it('returns the cost only on an endpoint its author marked trusted', async () => {
    const { api, request } = setup({ trustedDiagnostics: true });
    expect(((await api.handler(request())).body as any).meta.cost).toMatchObject({ readRows: 100, tenant: 'acme' });
  });

  it('answers the request when the hook throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { api, request } = setup({ hook: () => { throw new Error('boom'); } });
    expect((await api.handler(request())).status).toBe(200);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
