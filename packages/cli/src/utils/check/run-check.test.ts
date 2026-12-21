import { describe, expect, it, vi } from 'vitest';
import { checkDatasets, needsTenant, type CheckableDataset, type CompileQuery } from './run-check.js';

const statement = (sql: string) => ({ sql, parameters: [], preflightStatements: [] });

const orders: CheckableDataset = {
  timeKey: 'created_at',
  dimensions: { status: {}, created_at: {} },
  measures: { revenue: {}, trailing: {}, broken: {} },
  relationships: {
    customer: { kind: 'belongsTo', target: () => ({ dimensions: { country: {} } }) },
    lines: { kind: 'hasMany', target: () => ({ dimensions: { sku: {} } }) },
  },
};

describe('checkDatasets', () => {
  it('groups total samples by retained dimensions and uses a plain measure for other checks', async () => {
    const compile = vi.fn<CompileQuery>((_dataset, query) => statement(JSON.stringify(query)));
    const measures = { perProduct: { measure: 'units', keep: ['product'] }, units: {} };
    const dimensions = { product: {}, region: {} };
    await checkDatasets({ sales: { measures, dimensions } }, compile, async () => []);
    expect(compile.mock.calls.map(call => call[1])).toEqual([
      { measures: ['perProduct'], dimensions: ['product'] },
      { measures: ['units'] },
      { measures: ['units'], dimensions: ['product'] },
      { measures: ['units'], dimensions: ['region'] },
    ]);
  });

  it('plans each measure, each dimension under a working measure, related dimensions and the time axis', async () => {
    const compile = vi.fn<CompileQuery>((_dataset, query) => {
      // A time measure needs a time axis; the check retries with one.
      if ((query.measures as string[] | undefined)?.includes('trailing') && !query.by) throw new Error('needs by');
      return statement(JSON.stringify(query));
    });
    const planned: string[] = [];
    const explain = vi.fn(async ({ sql }: { sql: string }) => {
      planned.push(sql);
      if (sql.includes('broken')) throw new Error('column "nope" does not exist');
      return sql.includes('"by"') ? ['filtered sequential scan'] : [];
    });

    const [result] = await checkDatasets({ orders }, compile, explain);

    expect(planned).toEqual([
      '{"measures":["revenue"]}',
      '{"measures":["trailing"],"by":"month"}',
      '{"measures":["broken"]}',
      '{"dimensions":["status"],"measures":["revenue"]}',
      '{"dimensions":["created_at"],"measures":["revenue"]}',
      // to-one relationships only; hasMany traversal is refused by the planner.
      '{"dimensions":["customer.country"],"measures":["revenue"]}',
      '{"by":"month","measures":["revenue"]}',
    ]);
    expect(result).toEqual({
      dataset: 'orders',
      queries: 7,
      failures: [{ label: 'measure broken', stage: 'plan', message: 'column "nope" does not exist' }],
      warnings: ['filtered sequential scan'],
    });
  });

  it('reports a query that does not compile, with the original error', async () => {
    const compile: CompileQuery = () => { throw new Error('Unknown measure'); };
    const [result] = await checkDatasets({ events: { dimensions: {}, measures: { n: {} } } }, compile, async () => []);
    expect(result!.failures).toEqual([{ label: 'measure n', stage: 'compile', message: 'Unknown measure' }]);
    expect(result!.queries).toBe(0);
  });

  it('plans preflight statements before the query', async () => {
    const planned: string[] = [];
    await checkDatasets(
      { events: { dimensions: {}, measures: { n: {} } } },
      () => ({ sql: 'main', parameters: [], preflightStatements: [{ sql: 'guard', parameters: [] }] }),
      async ({ sql }) => { planned.push(sql); return []; },
    );
    expect(planned).toEqual(['guard', 'main']);
  });

  it('skips dimensions that are not groupable, here and through relationships, and SQL-backed related ones', async () => {
    const planned: string[] = [];
    await checkDatasets(
      {
        events: {
          dimensions: { status: {}, email: { groupable: false } },
          measures: { n: {} },
          relationships: { user: { kind: 'belongsTo', target: () => ({ dimensions: { plan: {}, ssn: { groupable: false }, displayName: { sql: 'upper(name)' } } }) } },
        },
      },
      (_dataset, query) => statement(JSON.stringify(query)),
      async ({ sql }) => { planned.push(sql); return []; },
    );
    expect(planned).toEqual([
      '{"measures":["n"]}',
      '{"dimensions":["status"],"measures":["n"]}',
      '{"dimensions":["user.plan"],"measures":["n"]}',
    ]);
  });

  it('uses a time grain the dataset allows', async () => {
    const planned: string[] = [];
    await checkDatasets(
      { events: { timeKey: 'at', timeGrains: ['day', 'week'], dimensions: {}, measures: { n: {} } } },
      (_dataset, query) => statement(JSON.stringify(query)),
      async ({ sql }) => { planned.push(sql); return []; },
    );
    expect(planned).toContain('{"by":"day","measures":["n"]}');
  });

  it('tries the next tenant id only when the engine rejects the value type, then keeps it', async () => {
    const tenantsUsed: (string | undefined)[] = [];
    const compile = vi.fn<CompileQuery>((_dataset, query, tenant) => {
      tenantsUsed.push(tenant);
      return { sql: `${tenant}|${JSON.stringify(query)}`, parameters: [tenant], preflightStatements: [] };
    });
    const explain = vi.fn(async ({ sql }: { sql: string }) => {
      if (sql.startsWith('text|')) throw new Error('invalid input syntax for type uuid: "text"');
      if (sql.startsWith('int|')) throw new Error('invalid input syntax for type uuid: "0"');
      return [];
    });
    const [result] = await checkDatasets(
      { orders: { tenantKey: 'tenant_id', dimensions: { status: {} }, measures: { n: {} } } },
      compile, explain, { tenants: ['text', 'int', 'uuid'] },
    );
    expect(result!.failures).toEqual([]);
    expect(result!.queries).toBe(2);
    expect(tenantsUsed).toEqual(['text', 'int', 'uuid', 'uuid']);
  });

  it('retries tenant types on a scoped join after an unscoped measure plans', async () => {
    const accounts = { tenantKey: 'tenant_id', dimensions: { plan: {} } };
    const events = {
      dimensions: {}, measures: { n: {} },
      relationships: { account: { kind: 'belongsTo', target: () => accounts } },
    };
    const compile: CompileQuery = (_dataset, query, tenant) => ({
      sql: JSON.stringify(query), parameters: [tenant], preflightStatements: [],
    });
    const [result] = await checkDatasets({ events }, compile, async ({ sql, parameters }) => {
      if (sql.includes('account.plan') && parameters[0] !== 'uuid') {
        throw new Error('invalid input syntax for type uuid: "text"');
      }
      return [];
    }, { tenants: ['text', 'uuid'] });
    expect(result!.queries).toBe(2);
    expect(result!.failures).toEqual([]);
  });

  it('reports a real planning error under the first tenant id without trying others', async () => {
    const compile = vi.fn<CompileQuery>((_dataset, query, tenant) => ({ sql: `${tenant}|${JSON.stringify(query)}`, parameters: [], preflightStatements: [] }));
    const [result] = await checkDatasets(
      { orders: { tenantKey: 'tenant_id', dimensions: {}, measures: { n: {} } } },
      compile,
      async () => { throw new Error('column "nope" does not exist'); },
      { tenants: ['text', 'int'] },
    );
    expect(result!.failures).toEqual([{ label: 'measure n', stage: 'plan', message: 'column "nope" does not exist' }]);
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('compiles a tenant-less dataset that joins a tenant-scoped target with a tenant', async () => {
    const Accounts = { tenantKey: 'tenant_id', dimensions: { plan: {} }, measures: {} };
    const Events = { dimensions: {}, measures: { n: {} }, relationships: { account: { kind: 'belongsTo', target: () => Accounts } } };
    const tenantsUsed: (string | undefined)[] = [];
    const compile = vi.fn<CompileQuery>((_dataset, query, tenant) => {
      tenantsUsed.push(tenant);
      return { sql: JSON.stringify(query), parameters: [], preflightStatements: [] };
    });
    const [result] = await checkDatasets({ events: Events }, compile, async () => [], { tenants: ['acme'] });
    expect(result!.failures).toEqual([]);
    expect(tenantsUsed).toEqual(['acme', 'acme']);
    expect(needsTenant(Events)).toBe(true);
    // A to-many link is never joined, so it doesn't call for a tenant.
    expect(needsTenant({ ...Events, relationships: { account: { kind: 'hasMany', target: () => Accounts } } })).toBe(false);
  });

  it('checks time measures when only separate lower and upper bounds are allowed', async () => {
    const events = {
      timeKey: 'createdAt', timeGrains: ['day'], dimensions: { createdAt: {} }, measures: { rolling: {} },
      filters: { createdAt: { field: 'createdAt', operators: ['gte', 'lt'] } },
    };
    const compile: CompileQuery = (_dataset, query) => {
      const filters = query.filters as { operator: string }[] | undefined;
      if (filters?.map(f => f.operator).join() !== 'gte,lt') throw new Error('need gte and lt');
      return statement(JSON.stringify(query));
    };
    const [result] = await checkDatasets({ events }, compile, async () => []);
    expect(result!.failures).toEqual([]);
    expect(result!.queries).toBe(3);
  });

  it('gives window and shift measures a grain they fit and a bounded range on the time dimension', async () => {
    const planned: string[] = [];
    // Mirrors the compiler: time measures need a bounded range, and a 7-day window rejects month buckets.
    const compile = vi.fn<CompileQuery>((_dataset, query) => {
      if ((query.measures as string[] | undefined)?.includes('rolling')) {
        if (!query.filters) throw new Error('Window measures require exactly one bounded time range');
        if (query.by === 'month') throw new Error('Window measure "rolling" must span whole "month" buckets.');
      }
      return statement(JSON.stringify(query));
    });
    const [result] = await checkDatasets(
      { events: { timeKey: 'created_at', dimensions: { createdAt: { column: 'created_at' } }, measures: { rolling: {} } } },
      compile,
      async ({ sql }) => { planned.push(sql); return []; },
    );
    expect(result!.failures).toEqual([]);
    expect(planned[0]).toBe('{"measures":["rolling"],"by":"day","filters":[{"field":"createdAt","operator":"between","value":["2026-01-04","2026-02-01"]}]}');
    // The time-axis query falls back to a grain the window fits, too.
    expect(planned.at(-1)).toBe('{"by":"day","measures":["rolling"],"filters":[{"field":"createdAt","operator":"between","value":["2026-01-04","2026-02-01"]}]}');
  });

  it('sizes a time sample to the dataset result limit', async () => {
    const planned: string[] = [];
    const compile = vi.fn<CompileQuery>((_dataset, query) => {
      const [filter] = (query.filters ?? []) as { value: [string, string] }[];
      if (!filter) throw new Error('Window measures require exactly one bounded time range');
      const days = (Date.parse(filter.value[1]) - Date.parse(filter.value[0])) / 86_400_000;
      if (days > 10) throw new Error('Window series exceeds the effective result limit of 10 buckets.');
      return statement(JSON.stringify(query));
    });
    const [result] = await checkDatasets(
      { events: { timeKey: 'created_at', timeGrains: ['day'], limits: { maxResultSize: 10 }, dimensions: { createdAt: { column: 'created_at' } }, measures: { rolling: {} } } },
      compile,
      async ({ sql }) => { planned.push(sql); return []; },
    );
    expect(result!.failures).toEqual([]);
    expect(planned[0]).toContain('"value":["2026-01-04","2026-01-13"]');
  });

  it('samples dimensions under a plain measure even when a nested one is declared first', async () => {
    const compile = vi.fn<CompileQuery>((_dataset, query) => statement(JSON.stringify(query)));
    const measures = { peak: { measure: 'units', grain: ['sku'], then: 'max' }, units: {} };
    await checkDatasets({ sales: { measures, dimensions: { region: {} } } }, compile, async () => []);
    expect(compile.mock.calls.map(call => call[1])).toContainEqual({ measures: ['units'], dimensions: ['region'] });
    expect(compile.mock.calls.map(call => call[1])).not.toContainEqual({ measures: ['peak'], dimensions: ['region'] });
  });
});
