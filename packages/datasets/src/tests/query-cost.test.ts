import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDatasetClient, dataset, dimension, measure, divide } from '../index.js';
import type { QueryBuilderFactoryLike, StatementOptions, StatementStatistics } from '../query-builder-protocol.js';
import type { QueryCost } from '../types.js';
import { statementRunner } from '../utils/statement-runner.js';
import { QueryCostTracker } from '../utils/query-cost.js';

const Orders = dataset('orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  dimensions: { country: dimension.string() },
  measures: {
    revenue: measure.sum('amount'),
    count: measure.count('id'),
    average: measure.derived({ uses: { revenue: 'revenue', count: 'count' }, formula: ({ revenue, count }) => divide(revenue, count) }),
  },
});
const query = { dimensions: ['country' as const], measures: ['revenue' as const] };
const runtime = { tenant: 'acme' };
const STATISTICS: StatementStatistics = { readRows: 100, readBytes: 800, elapsedMs: 2, queryId: 'q1' };

/** A builder whose statements report `statistics`, or nothing when it is null. */
function factory(statistics: StatementStatistics | null = STATISTICS) {
  const options: Array<StatementOptions | undefined> = [];
  const answer = async (given?: StatementOptions) => {
    options.push(given);
    if (statistics) given?.onStatistics?.(statistics);
    return [{ country: 'ES', revenue: 5 }];
  };
  const builder: any = new Proxy({}, {
    get: (_, method) => {
      if (method === 'then') return undefined;
      if (method === 'execute') return answer;
      if (method === 'toSQLWithParams') return () => ({ sql: 'SELECT 1', parameters: [] });
      return () => builder;
    },
  });
  const queryBuilder = {
    table: () => builder,
    rawQuery: async (_sql: string, _params?: unknown[], given?: StatementOptions) => answer(given),
  } as unknown as QueryBuilderFactoryLike;
  return { queryBuilder, options };
}
const OWN: QueryCost = {
  dataset: 'orders', tenant: 'acme', cached: false, statements: 1,
  readRows: 100, readBytes: 800, elapsedMs: 2, queryIds: ['q1'],
};
const CACHED: QueryCost = { dataset: 'orders', tenant: 'acme', cached: true };

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('query cost', () => {
  it('is off by default, and asks the builder for nothing', async () => {
    const { queryBuilder, options } = factory();
    const result = await createDatasetClient({ queryBuilder }).execute(Orders, query, { runtime });
    expect(result.meta).not.toHaveProperty('cost');
    expect(options[0]).not.toHaveProperty('onStatistics');
  });

  it('adds the cost, dataset and tenant to the result and reports it', async () => {
    const costs: QueryCost[] = [];
    const client = createDatasetClient({ queryBuilder: factory().queryBuilder, queryCost: cost => { costs.push(cost); } });
    const result = await client.execute(Orders, query, { runtime });
    expect(result.data).toEqual([{ country: 'ES', revenue: '5' }]);
    expect(result.meta?.cost).toEqual(OWN);
    expect(costs).toEqual([OWN]);
    // Derived measures run as raw SQL rather than through the builder.
    expect((await client.execute(Orders, { measures: ['average'] }, { runtime })).meta?.cost).toEqual(OWN);
  });

  it('can be set for one call', async () => {
    const client = createDatasetClient({ queryBuilder: factory().queryBuilder });
    expect((await client.execute(Orders, query, { runtime, queryCost: true })).meta?.cost).toEqual(OWN);
    expect((await client.execute(Orders, query, { runtime })).meta).not.toHaveProperty('cost');
  });

  it('marks cached results instead of repeating the original cost', async () => {
    const costs: QueryCost[] = [];
    const client = createDatasetClient({
      queryBuilder: factory().queryBuilder, cache: { ttlMs: 60_000 }, queryCost: cost => { costs.push(cost); },
    });
    const first = await client.execute(Orders, query, { runtime });
    const second = await client.execute(Orders, query, { runtime });
    expect([first.meta?.cost, second.meta?.cost]).toEqual([OWN, CACHED]);
    expect(costs).toEqual([OWN, CACHED]);
  });

  it('counts a query shared by concurrent calls once', async () => {
    const { queryBuilder, options } = factory();
    const client = createDatasetClient({ queryBuilder, cache: { ttlMs: 60_000 }, queryCost: true });
    const results = await Promise.all([1, 2, 3].map(() => client.execute(Orders, query, { runtime })));
    expect(options).toHaveLength(1);
    expect(results.map(result => result.meta?.cost?.cached)).toEqual([false, true, true]);
  });

  it('reports a background refresh separately from the stale result it follows', async () => {
    vi.useFakeTimers();
    const costs: QueryCost[] = [];
    const client = createDatasetClient({
      queryBuilder: factory().queryBuilder,
      cache: { ttlMs: 1_000, staleWhileRevalidateMs: 60_000 },
      queryCost: cost => { costs.push(cost); },
    });
    await client.execute(Orders, query, { runtime });
    vi.advanceTimersByTime(5_000);
    const stale = await client.execute(Orders, query, { runtime });
    await vi.runAllTimersAsync();
    expect(stale.meta?.cost).toEqual(CACHED);
    expect(costs.filter(cost => !cost.cached)).toHaveLength(2);
    expect(costs.filter(cost => cost.cached)).toHaveLength(1);
  });

  it('leaves the counters out for a builder that has no statistics', async () => {
    const client = createDatasetClient({ queryBuilder: factory(null).queryBuilder, queryCost: true });
    const result = await client.execute(Orders, query, { runtime });
    expect(result.meta?.cost).toEqual({ dataset: 'orders', tenant: 'acme', cached: false, statements: 1 });
  });

  it('sums every statement, and reports no total when one is missing', async () => {
    const run = async (report: (index: number) => boolean) => {
      let index = 0;
      const queryBuilder = {
        table: () => { throw new Error('unused'); },
        rawQuery: async (_sql: string, _params?: unknown[], options?: StatementOptions) => {
          if (report(index++)) options?.onStatistics?.(STATISTICS);
          return [];
        },
      } as unknown as QueryBuilderFactoryLike;
      const statement = { sql: 'SELECT 1', parameters: [] };
      const tracker = QueryCostTracker.for(true, { dataset: 'orders', tenant: undefined })!;
      const pending = tracker.measure(async costs => {
        await statementRunner(queryBuilder, { kind: 'raw', statement }, { preflight: [statement], costs }).execute();
        return {};
      });
      return (await tracker.attach(pending) as { meta: { cost: QueryCost } }).meta.cost;
    };
    expect(await run(() => true)).toMatchObject({ statements: 2, readRows: 200, readBytes: 1600, elapsedMs: 4, queryIds: ['q1', 'q1'] });
    const partial = await run(index => index === 0);
    expect(partial).toMatchObject({ statements: 2 });
    expect(partial).not.toHaveProperty('readRows');
  });

  it('returns the rows when the callback throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = createDatasetClient({ queryBuilder: factory().queryBuilder, queryCost: () => { throw new Error('boom'); } });
    expect((await client.execute(Orders, query, { runtime })).data).toHaveLength(1);
    expect(error).toHaveBeenCalledOnce();
  });

  it('logs a rejected async callback instead of leaving it unhandled', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const queryCost = async () => { throw new Error('boom'); };
    const client = createDatasetClient({ queryBuilder: factory().queryBuilder, queryCost });
    await client.execute(Orders, query, { runtime });
    await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  });

  it("leaves out statements the builder's own cache answered, and reports their refresh separately", async () => {
    const costs: QueryCost[] = [];
    const tracker = QueryCostTracker.for(cost => { costs.push(cost); }, { dataset: 'orders', tenant: 'acme' })!;
    let refresh = () => {};
    const pending = tracker.measure(async collector => {
      const { onCached, onStatistics } = collector.statement();
      onCached();
      refresh = () => onStatistics(STATISTICS);
      return {};
    });
    expect((await tracker.attach(pending) as { meta: { cost: QueryCost } }).meta.cost).toEqual(CACHED);
    refresh();
    expect(costs).toEqual([CACHED, OWN]);

    const mixed = QueryCostTracker.for(true, { dataset: 'orders', tenant: 'acme' })!;
    const partly = mixed.measure(async collector => {
      collector.statement().onCached();
      collector.statement().onStatistics(STATISTICS);
      return {};
    });
    expect((await mixed.attach(partly) as { meta: { cost: QueryCost } }).meta.cost).toEqual(OWN);
  });

  it('does not claim a statement count for a backend, which runs its own', async () => {
    const backend = { name: 'test', execute: async () => ({ data: [], meta: {} }) };
    const client = createDatasetClient({ backend: backend as never, queryCost: true });
    const result = await client.execute(Orders, query, { runtime });
    expect(result.meta?.cost).toEqual({ dataset: 'orders', tenant: 'acme', cached: false });
  });
});
