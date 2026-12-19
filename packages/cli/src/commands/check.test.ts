import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../utils/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warn: vi.fn(), indent: vi.fn(), newline: vi.fn() },
}));

import { logger } from '../utils/logger.js';
import { checkCommand } from './check.js';
import type { ExplainStatement } from '../utils/check/run-check.js';

const mcpSourceSymbol = Symbol.for('hypequery.mcp-source.v1');

function apiWithDatasets(datasets: Record<string, unknown>, analytics: unknown) {
  const api = {};
  Object.defineProperty(api, mcpSourceSymbol, {
    value: { version: 1, datasets, resolveAnalytics: () => analytics },
    enumerable: false,
  });
  return api;
}

async function entrypointFile(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hq-check-'));
  const file = path.join(dir, 'api.ts');
  await writeFile(file, 'export const api = {};\n', 'utf8');
  return file;
}

describe('hypequery check', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code ?? 0}`);
    }) as never);
  });

  afterEach(() => { exit.mockRestore(); });

  const compileDataset = vi.fn((_dataset: unknown, query: unknown) => ({
    sql: JSON.stringify(query), parameters: [], preflightStatements: [],
  }));

  it('compiles tenant-scoped datasets with a tenant and passes when every query plans', async () => {
    const withExplainer = vi.fn(async (_db: string, _entry: string, work: (explain: ExplainStatement) => Promise<never>) =>
      work(async () => []));
    await checkCommand(await entrypointFile(), { database: 'postgres', tenant: 'acme' }, {
      loadApi: async () => apiWithDatasets(
        { orders: { tenantKey: 'tenant_id', dimensions: { status: {} }, measures: { revenue: {} } } },
        { compileDataset },
      ),
      withExplainer: withExplainer as never,
    });
    expect(withExplainer).toHaveBeenCalledWith('postgres', expect.any(String), expect.any(Function));
    expect(compileDataset).toHaveBeenCalledWith(expect.anything(), { measures: ['revenue'] }, { runtime: { tenant: { id: 'acme' } } });
    expect(logger.success).toHaveBeenCalledWith('orders: 2 queries planned');
    expect(exit).not.toHaveBeenCalled();
  });

  it('passes --tenant when a tenant-less dataset joins a tenant-scoped one', async () => {
    const compile = vi.fn((_dataset: unknown, query: unknown) => ({ sql: JSON.stringify(query), parameters: [], preflightStatements: [] }));
    const Accounts = { tenantKey: 'tenant_id', dimensions: { plan: {} }, measures: {} };
    await checkCommand(await entrypointFile(), { database: 'postgres', tenant: 'acme' }, {
      loadApi: async () => apiWithDatasets(
        { events: { dimensions: {}, measures: { n: {} }, relationships: { account: { kind: 'belongsTo', target: () => Accounts } } } },
        { compileDataset: compile },
      ),
      withExplainer: (async (_db: string, _entry: string, work: (explain: ExplainStatement) => Promise<never>) => work(async () => [])) as never,
    });
    expect(compile).toHaveBeenCalledWith(expect.anything(), { dimensions: ['account.plan'], measures: ['n'] }, { runtime: { tenant: { id: 'acme' } } });
    expect(exit).not.toHaveBeenCalled();
  });

  it('exits 1 and names the failing query when one does not plan', async () => {
    const withExplainer = async (_db: string, _entry: string, work: (explain: ExplainStatement) => Promise<never>) =>
      work(async ({ sql }) => { if (sql.includes('status')) throw new Error('column "status" does not exist'); return []; });
    await expect(checkCommand(await entrypointFile(), { database: 'postgres' }, {
      loadApi: async () => apiWithDatasets({ orders: { dimensions: { status: {} }, measures: { revenue: {} } } }, { compileDataset }),
      withExplainer: withExplainer as never,
    })).rejects.toThrow('process.exit:1');
    expect(logger.indent).toHaveBeenCalledWith('dimension status (plan): column "status" does not exist');
  });

  it('reports an entrypoint that fails to load, such as a dataset its engine refuses', async () => {
    await expect(checkCommand(await entrypointFile(), { database: 'postgres' }, {
      loadApi: async () => { throw new Error('Dataset "orders" uses measure.merge, which Postgres cannot run.'); },
    })).rejects.toThrow('process.exit:1');
    expect(vi.mocked(logger.error).mock.calls[0]![0]).toMatch(/failed to load: Dataset "orders" uses measure.merge/);
  });

  it('refuses an unknown engine', async () => {
    await expect(checkCommand(await entrypointFile(), { database: 'mysql' }, {
      loadApi: async () => apiWithDatasets({ orders: { dimensions: {}, measures: { n: {} } } }, { compileDataset }),
    })).rejects.toThrow(/Unsupported database "mysql" for check/);
  });

  it('detects the engine after loading the API, whose .env may name it', async () => {
    const previous = { DATABASE_URL: process.env.DATABASE_URL, CLICKHOUSE_URL: process.env.CLICKHOUSE_URL, CLICKHOUSE_HOST: process.env.CLICKHOUSE_HOST };
    delete process.env.DATABASE_URL; delete process.env.CLICKHOUSE_URL; delete process.env.CLICKHOUSE_HOST;
    const withExplainer = vi.fn(async (_db: string, _entry: string, work: (explain: ExplainStatement) => Promise<never>) =>
      work(async () => []));
    try {
      await checkCommand(await entrypointFile(), {}, {
        loadApi: async () => {
          process.env.DATABASE_URL = 'postgres://user@host/db';
          return apiWithDatasets({ orders: { dimensions: {}, measures: { n: {} } } }, { compileDataset });
        },
        withExplainer: withExplainer as never,
      });
      expect(withExplainer).toHaveBeenCalledWith('postgres', expect.any(String), expect.any(Function));
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });

  it('tries typed placeholder tenants when --tenant is not given', async () => {
    const tenants: unknown[] = [];
    const compile = vi.fn((_dataset: unknown, query: unknown, context?: { runtime: { tenant: { id: string } } }) => {
      tenants.push(context?.runtime.tenant.id);
      return { sql: `${context?.runtime.tenant.id}|${JSON.stringify(query)}`, parameters: [], preflightStatements: [] };
    });
    const withExplainer = vi.fn(async (_db: string, _entry: string, work: (explain: ExplainStatement) => Promise<never>) =>
      work(async ({ sql }) => {
        if (!sql.startsWith('00000000-')) throw new Error('invalid input syntax for type uuid');
        return [];
      }));
    await checkCommand(await entrypointFile(), { database: 'postgres' }, {
      loadApi: async () => apiWithDatasets(
        { orders: { tenantKey: 'tenant_id', dimensions: {}, measures: { n: {} } } },
        { compileDataset: compile },
      ),
      withExplainer: withExplainer as never,
    });
    expect(tenants).toEqual(['__hypequery_check__', '0', '00000000-0000-0000-0000-000000000000']);
    expect(logger.success).toHaveBeenCalledWith('orders: 1 query planned');
  });
});
