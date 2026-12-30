import { validateProtocolDeploymentContract } from '@hypequery/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  createPortableSemanticExecutor,
  PortableExecutionBudgetError,
  PortableExecutionTenantError,
  PortableExecutionUnsupportedError,
  type PortableSemanticExecutionInput,
} from './portable-executor.js';
import type { QueryBuilderFactoryLike, QueryBuilderLike } from './query-builder-protocol.js';
import { createQueryBuilder } from '../../clickhouse/src/index.js';

const REVISION = 'a'.repeat(64);

const AUTHENTICATED = {
  access: { kind: 'authenticated', roles: [], scopes: [] },
  tenant: { kind: 'required', mode: 'auto-inject', column: 'tenant_id' },
} as const;

function deployment() {
  return validateProtocolDeploymentContract({
    kind: 'hypequery-deployment',
    version: 2,
    datasets: [{
      name: 'orders',
      source: 'analytics.orders',
      tenant: { kind: 'required', field: 'tenant_id' },
      timeField: 'createdAt',
      dimensions: [
        {
          name: 'createdAt', type: 'timestamp', source: { kind: 'column', column: 'created_at' },
          filterable: true, groupable: true,
        },
        {
          name: 'status', type: 'string', source: { kind: 'column', column: 'status' },
          filterable: true, groupable: true,
        },
        {
          name: 'amount', type: 'number', source: { kind: 'column', column: 'amount_cents' },
          filterable: false, groupable: false,
        },
      ],
      measures: [{ name: 'revenue', aggregation: 'sum', field: 'amount', filters: [] }],
      filters: [{ name: 'status', field: 'status', operators: ['eq'] }],
      relationships: [],
      endpoint: AUTHENTICATED,
    }],
  });
}

/**
 * A builder whose every method chains back to itself, so only `execute` needs
 * describing. A fresh proxy per call would hand the planner a builder whose
 * `execute` is not the one under test.
 */
function chainingBuilder(
  execute: (options?: { abortSignal?: AbortSignal }) => Promise<unknown>,
): QueryBuilderLike {
  const builder = new Proxy({} as QueryBuilderLike, {
    get: (_target, property: string) => {
      if (property === 'execute') return execute;
      if (property === 'toSQLWithParams') return () => ({ sql: 'SELECT 1', parameters: [] });
      return () => builder;
    },
  });
  return builder;
}

/** Records the SQL the planner produced and returns canned rows. */
function recordingFactory(rows: Record<string, unknown>[] = [{ status: 'paid', revenue: 10 }]) {
  const sql: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const factory: QueryBuilderFactoryLike = {
    table(table: string) {
      const parts: string[] = [];
      const chain = new Proxy({} as QueryBuilderLike, {
        get(_target, property: string) {
          if (property === 'toSQLWithParams') {
            return () => ({ sql: `SELECT ${parts.join(' ')} FROM ${table}`, parameters: [] });
          }
          if (property === 'execute') {
            return async (options?: { abortSignal?: AbortSignal }) => {
              signals.push(options?.abortSignal);
              sql.push(`SELECT ${parts.join(' ')} FROM ${table}`);
              if (options?.abortSignal?.aborted) {
                throw new Error('aborted');
              }
              return rows;
            };
          }
          return (...args: unknown[]) => {
            parts.push(`${property}(${args.filter(a => a !== undefined).map(String).join(',')})`);
            return chain;
          };
        },
      });
      return chain;
    },
    rawQuery: async () => [],
  };
  return { factory, sql, signals };
}

/** The same contract with no tenant field, published through a public endpoint. */
function untenantedDeployment() {
  const base = deployment();
  const [dataset] = base.datasets;
  const open = { access: { kind: 'public' }, tenant: { kind: 'not-required' } } as const;
  return validateProtocolDeploymentContract({
    ...base,
    datasets: [{
      ...dataset,
      tenant: { kind: 'not-required' },
      endpoint: open,
    }],
  });
}

/** The same contract publishing `revenue / nullIfZero(orders)` as a derived measure. */
function derivedDeployment() {
  const base = deployment();
  const [dataset] = base.datasets;
  const guard = (operand: unknown) => ({ kind: 'call', function: 'nullIfZero', args: [operand] });
  return validateProtocolDeploymentContract({
    ...base,
    datasets: [{
      ...dataset,
      measures: [
        ...dataset.measures,
        { name: 'orderCount', aggregation: 'count', field: 'status', filters: [] },
        {
          kind: 'derived',
          name: 'aov',
          uses: [{ alias: 'revenue', measure: 'revenue' }, { alias: 'orders', measure: 'orderCount' }],
          expression: {
            kind: 'binary', operator: 'divide',
            left: { kind: 'reference', name: 'revenue' },
            right: guard({ kind: 'reference', name: 'orders' }),
          },
        },
      ],
    }],
  });
}

function input(
  overrides: Partial<PortableSemanticExecutionInput> = {},
  contract = deployment(),
): PortableSemanticExecutionInput {
  const dataset = contract.datasets[0];
  return {
    deployment: contract,
    dataset,
    operation: {
      kind: 'dataset', dataset: 'orders', dimensions: ['status'], measures: ['revenue'],
    } as never,
    tenant: 'acme',
    budget: { maxRows: 100 },
    activationRevision: REVISION,
    ...overrides,
  };
}

describe('portable semantic execution', () => {
  it('executes a dataset invocation from the contract alone', async () => {
    const { factory, sql } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    const result = await execute(input());

    expect(result).toMatchObject({
      kind: 'hypequery-semantic-invocation-result',
      version: 1,
      activationRevision: REVISION,
      meta: { rowCount: 1 },
    });
    expect(result.data).toHaveLength(1);
    // No customer module was loaded: the physical table and column mappings
    // came from the contract by way of rehydration.
    expect(sql[0]).toContain('analytics.orders');
  });

  it('executes a derived measure from the formula the contract carries', async () => {
    const rawSql: string[] = [];
    const factory: QueryBuilderFactoryLike = {
      ...recordingFactory().factory,
      rawQuery: async (sql: string) => { rawSql.push(sql); return [{ status: 'paid', aov: 4 }]; },
    } as QueryBuilderFactoryLike;
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const contract = derivedDeployment();

    const result = await execute(input({
      operation: {
        kind: 'dataset', dataset: 'orders', dimensions: ['status'], measures: ['aov'],
      } as never,
    }, contract));

    expect(result.meta.rowCount).toBe(1);
    // The aliases the contract declared are the ones the SQL is written in.
    expect(rawSql[0]).toContain('NULLIF');
    expect(rawSql[0]).toContain('aov');
    expect(rawSql[0]).toContain('analytics.orders');
  });

  it('applies the resolved tenant to the plan', async () => {
    const { factory, sql } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    await execute(input({ tenant: 'acme' }));

    expect(sql[0]).toContain('tenant_id');
    expect(sql[0]).toContain('acme');
  });

  it('refuses a resolved tenant it has no field to scope by', async () => {
    const { factory, sql } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    // The contract validator refuses to pair a tenant-requiring endpoint with
    // this dataset, but the executor is exported on its own and typed
    // structurally, so it cannot assume a caller went through that validator.
    const contract = untenantedDeployment();

    await expect(execute(input({ tenant: 'acme' }, contract)))
      .rejects.toThrow(PortableExecutionTenantError);
    // Refused before the query was built, not filtered out of the results.
    expect(sql).toHaveLength(0);
    // A dataset with no tenant field is still served when no tenant is resolved.
    await execute(input({ tenant: undefined }, contract));
    expect(sql).toHaveLength(1);
  });

  // -- fail closed ---------------------------------------------------------

  it('reports the unsupported-capability code a caller maps to a failure category', async () => {
    const { factory } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const contract = deployment();

    await execute(input({
      dataset: { ...contract.datasets[0], name: 'absent' } as never,
      operation: { kind: 'dataset', dataset: 'absent', measures: ['revenue'] } as never,
    }, contract)).catch((error: PortableExecutionUnsupportedError) => {
      expect(error.code).toBe('HQ_SEMANTIC_UNSUPPORTED_CAPABILITY');
      expect(error.message).toMatch(/not part of the activated contract/);
    });
    expect.assertions(2);
  });

  it('refuses a filter the contract cannot express as a comparison', async () => {
    const { factory } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    await expect(execute(input({
      operation: {
        kind: 'dataset', dataset: 'orders', measures: ['revenue'],
        filters: [{ kind: 'logical', operator: 'not', operand: { kind: 'literal', value: true } }],
      } as never,
    }))).rejects.toThrow(PortableExecutionUnsupportedError);
  });

  it('runs and/or/not filters through the query builder (RFC 0029)', async () => {
    const statements: string[] = [];
    const real = createQueryBuilder({ url: 'http://127.0.0.1:1' });
    const wrap = (builder: object): QueryBuilderLike => new Proxy(builder, {
      get(target, property) {
        if (property === 'execute') {
          return async () => {
            statements.push((target as { toSQL(): string }).toSQL());
            return [{ revenue: 10 }];
          };
        }
        const value = Reflect.get(target, property);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const result = value.apply(target, args);
          return result && typeof result === 'object' && 'toSQL' in result ? wrap(result) : result;
        };
      },
    }) as QueryBuilderLike;
    const factory = { table: (name: string) => wrap(real.datasetTable(name as never)), rawQuery: async () => [] } as unknown as QueryBuilderFactoryLike;
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const status = (value: string) => ({
      kind: 'comparison', operator: 'eq',
      left: { kind: 'reference', name: 'status' },
      right: { kind: 'literal', value },
    });

    await execute(input({
      operation: {
        kind: 'dataset', dataset: 'orders', measures: ['revenue'],
        filters: [
          { kind: 'logical', operator: 'or', operands: [status('paid'), status('refunded')] },
          // `status` allows only eq: a double negation is eq again; a single one would be refused.
          { kind: 'logical', operator: 'not', operand: { kind: 'logical', operator: 'not', operand: { kind: 'logical', operator: 'or', operands: [status('a'), status('b')] } } },
        ],
      } as never,
    }));

    expect(statements[0]).toContain("(analytics.orders.status = 'paid' OR analytics.orders.status = 'refunded')");
    expect(statements[0]).toContain("(analytics.orders.status = 'a' OR analytics.orders.status = 'b')");
    expect(statements[0]).toContain("tenant_id = 'acme'");
  });

  it('resolves inDateRange with its own clock and fills the series (RFC 0029)', async () => {
    const raw: { sql: string; parameters: unknown }[] = [];
    const factory: QueryBuilderFactoryLike = {
      ...recordingFactory().factory,
      table: (name: string) => createQueryBuilder({ url: 'http://127.0.0.1:1' }).datasetTable(name as never) as unknown as QueryBuilderLike,
      rawQuery: async (sql: string, parameters?: unknown) => { raw.push({ sql, parameters }); return []; },
    } as QueryBuilderFactoryLike;
    const execute = createPortableSemanticExecutor({ queryBuilder: factory, now: () => new Date('2026-11-22T10:00:00Z') });

    await execute(input({
      operation: {
        kind: 'dataset', dataset: 'orders', measures: ['revenue'], by: 'day', fill: true, timezone: 'Europe/Berlin',
        filters: [{
          kind: 'comparison', operator: 'inDateRange',
          left: { kind: 'reference', name: 'createdAt' },
          right: { kind: 'literal', value: 'last 7 days' },
        }],
      } as never,
    }));

    const main = raw.find(statement => statement.sql.includes('_hq_values'))!;
    expect(main.sql).toContain('_hq_series');
    expect(JSON.stringify(main.parameters ?? main.sql)).toContain('2026-11-15');
    expect(JSON.stringify(main.parameters ?? main.sql)).toContain('2026-11-22');
  });

  // -- budgets -------------------------------------------------------------

  it('applies the budget as the limit when the caller omits one', async () => {
    const { factory, sql } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    await execute(input({ budget: { maxRows: 25 } }));

    // Otherwise an omitted limit would be an unbounded scan. The planner asks
    // for one extra row so `hasMore` is exact without a second count query.
    expect(sql[0]).toContain('limit(26)');
  });

  it('bounds returned rows to the effective budget', async () => {
    const rows = Array.from({ length: 9 }, (_, index) => ({ status: `s${index}` }));
    const { factory } = recordingFactory(rows);
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    const result = await execute(input({ budget: { maxRows: 3 } }));

    // The planner applies the limit itself; the executor's own row check is
    // defense-in-depth against a builder that ignores it.
    expect(result.data).toHaveLength(3);
    expect(result.meta.rowCount).toBe(3);
  });

  it('rejects a result that exceeds the response byte budget', async () => {
    const { factory } = recordingFactory([{ note: 'x'.repeat(500) }]);
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    const pending = execute(input({ budget: { maxRows: 100, maxResponseBytes: 64 } }));
    await expect(pending).rejects.toThrow(PortableExecutionBudgetError);
    await expect(pending).rejects.toThrow(/is \d+ bytes; the effective limit is 64/);
  });

  // -- cancellation and deadlines -----------------------------------------

  it('propagates a caller abort to the in-flight database request', async () => {
    const controller = new AbortController();
    let observed: AbortSignal | undefined;
    const factory: QueryBuilderFactoryLike = {
      table: () => chainingBuilder(async options => {
        observed = options?.abortSignal;
        // Abort while the request is in flight, which is the only window that
        // matters — the listener is released once execution settles.
        controller.abort();
        throw new Error('aborted');
      }),
      rawQuery: async () => [],
    };
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    await expect(execute(input({ signal: controller.signal }))).rejects.toThrow();
    // Chained rather than the caller's own signal, so a deadline can abort
    // independently of the caller.
    expect(observed).not.toBe(controller.signal);
    expect(observed?.aborted).toBe(true);
  });

  it('aborts the underlying request when the deadline elapses', async () => {
    vi.useFakeTimers();
    try {
      let observed: AbortSignal | undefined;
      const factory: QueryBuilderFactoryLike = {
        table: () => chainingBuilder(async options => {
          observed = options?.abortSignal;
          return await new Promise((_resolve, reject) => {
            options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        }),
        rawQuery: async () => [],
      };
      const execute = createPortableSemanticExecutor({ queryBuilder: factory });
      const pending = execute(input({ budget: { maxRows: 10, deadlineMs: 1_000 } }));
      // A driver abort rejection is reported as the budget it overran, not as
      // the generic execution failure it arrives as.
      const assertion = expect(pending).rejects.toThrow(PortableExecutionBudgetError);

      await vi.advanceTimersByTimeAsync(1_100);
      await assertion;
      expect(observed?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses to start when the caller has already aborted', async () => {
    const { factory } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const controller = new AbortController();
    controller.abort();

    await expect(execute(input({ signal: controller.signal }))).rejects.toThrow();
  });

  it('reports a caller abort as cancellation rather than as a spent deadline', async () => {
    const controller = new AbortController();
    const factory: QueryBuilderFactoryLike = {
      table: () => chainingBuilder(async options => await new Promise((_resolve, reject) => {
        options?.abortSignal?.addEventListener('abort', () => reject(new Error('aborted')));
      })),
      rawQuery: async () => [],
    };
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const pending = execute(input({
      budget: { maxRows: 10, deadlineMs: 60_000 }, signal: controller.signal,
    }));
    const assertion = expect(pending).rejects.not.toThrow(PortableExecutionBudgetError);

    controller.abort();
    await assertion;
  });

  // -- activation ----------------------------------------------------------

  it('rebuilds once per activation and again when it changes', async () => {
    const { factory } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });
    const first = deployment();
    const second = deployment();

    const a = await execute(input({}, first));
    const b = await execute(input({}, first));
    const c = await execute(input({ activationRevision: 'b'.repeat(64) }, second));

    expect(a.activationRevision).toBe(REVISION);
    expect(b.activationRevision).toBe(REVISION);
    // A rollback or roll-forward is a new revision, so the memo cannot serve a
    // superseded generation's catalog.
    expect(c.activationRevision).toBe('b'.repeat(64));
  });

  it('serves a rolled-back generation from its own contract', async () => {
    const { factory, sql } = recordingFactory();
    const execute = createPortableSemanticExecutor({ queryBuilder: factory });

    await execute(input({}, deployment()));
    const rolledBack = validateProtocolDeploymentContract(
      JSON.parse(JSON.stringify(deployment()).replace('analytics.orders', 'analytics.orders_v1')),
    );
    await execute(input({ activationRevision: 'c'.repeat(64) }, rolledBack));

    expect(sql[0]).toContain('analytics.orders');
    expect(sql[1]).toContain('analytics.orders_v1');
  });
});
