/**
 * RFC 0015 relationship measures through the data plane Cloud runs. The cases
 * are the draft vectors in `specs/security-protocol/drafts/relationship-measures-v1`:
 * the gateway must accept a qualified measure exactly where the datasets
 * planner can plan it, and refuse the rest by the rule, or as unknown when
 * the caller may not see it (RFC 0019).
 */

import { readFileSync } from 'node:fs';
import { createPortableSemanticExecutor, projectAgentSafeCatalog } from '@hypequery/datasets';
import type { QueryBuilderFactoryLike, QueryBuilderLike } from '@hypequery/datasets';
import { resolveProtocolVisibleDatasetFields, validateProtocolDeploymentContract, validateProtocolFieldVisibility } from '@hypequery/protocol';
import type { ProtocolDeploymentDatasetAnyVersion } from '@hypequery/protocol';
import { describe, expect, it, vi } from 'vitest';
import { projectAuthorizedDeploymentContract } from './authorized-contract.js';
import {
  createDeploymentSemanticDataPlane,
  DeploymentSemanticInvocationError,
  type DeploymentSemanticExecutionInput,
} from './semantic-data-plane.js';

interface Case {
  readonly id: string;
  readonly operation: Record<string, unknown>;
  readonly policy?: string;
  readonly path?: string;
  readonly message?: string;
}

const vectors = JSON.parse(readFileSync(
  new URL('../../../specs/security-protocol/drafts/relationship-measures-v1/cases.json', import.meta.url), 'utf8',
)) as {
  contract: { datasets: Record<string, unknown>[] };
  policies: Record<string, unknown>;
  accepted: Case[];
  rejected: Case[];
};

const REVISION = 'c'.repeat(64);

function plane(policy?: string, execute = stubExecute()) {
  return createDeploymentSemanticDataPlane({
    deployment: vectors.contract as never,
    activationRevision: REVISION,
    ...(policy === undefined ? {} : { resolveFieldVisibility: async () => vectors.policies[policy] }),
    execute,
  });
}

function stubExecute() {
  return vi.fn(async (_input: DeploymentSemanticExecutionInput) => ({
    kind: 'hypequery-semantic-invocation-result',
    version: 1,
    activationRevision: REVISION,
    data: [],
    meta: { rowCount: 0 },
  }));
}

function invoke(dataPlane: ReturnType<typeof plane>, operation: Record<string, unknown>) {
  return dataPlane.invoke({
    invocation: {
      kind: 'hypequery-semantic-invocation',
      version: 2,
      target: { project: 'shop', environment: 'production' },
      operation,
    },
  });
}

async function refusal(promise: Promise<unknown>): Promise<DeploymentSemanticInvocationError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DeploymentSemanticInvocationError) return error;
    throw error;
  }
  throw new Error('Expected the invocation to be refused.');
}

function renderArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'function') return '<fn>';
  try {
    return JSON.stringify(arg) ?? String(arg);
  } catch {
    return '<value>';
  }
}

/** Records the builder calls the portable executor makes, as pseudo-SQL. */
function recordingBuilder() {
  const sql: string[] = [];
  const factory: QueryBuilderFactoryLike = {
    table(table: string) {
      const parts: string[] = [];
      const render = () => `FROM ${table} ${parts.join(' ')}`;
      const chain = new Proxy({} as QueryBuilderLike, {
        get: (_target, property: string) => {
          if (property === 'execute') return async () => { sql.push(render()); return []; };
          if (property === 'toSQLWithParams') return () => ({ sql: render(), parameters: [] });
          if (property === 'toSQL') return () => render();
          return (...args: unknown[]) => {
            parts.push(`${property}(${args.filter(arg => arg !== undefined).map(renderArg).join(', ')})`);
            return chain;
          };
        },
      });
      return chain;
    },
    rawQuery: async <T = Record<string, unknown>>(query: string): Promise<T[]> => {
      sql.push(query);
      return [] as T[];
    },
  };
  return { factory, sql };
}

describe('relationship measures at the data plane (RFC 0015)', () => {
  it('reads a valid contract', () => {
    expect(() => validateProtocolDeploymentContract(vectors.contract)).not.toThrow();
  });

  it.each(vectors.accepted.map(entry => [entry.id, entry] as const))('accepts %s', async (_id, entry) => {
    const execute = stubExecute();
    await invoke(plane(entry.policy, execute), entry.operation);
    expect(execute).toHaveBeenCalledOnce();
    expect((execute.mock.calls[0]![0].operation as { measures?: readonly unknown[] }).measures?.map(String)).toEqual(entry.operation.measures);
  });

  it.each(vectors.rejected.map(entry => [entry.id, entry] as const))('refuses %s', async (_id, entry) => {
    const execute = stubExecute();
    const error = await refusal(invoke(plane(entry.policy, execute), entry.operation));
    expect(execute).not.toHaveBeenCalled();
    expect(error.category).toBe('input-invalid');
    expect(error.path).toBe(entry.path);
    expect(error.message).toContain(entry.message);
  });

  it('runs every accepted case on the portable executor', async () => {
    for (const entry of vectors.accepted) {
      const { factory, sql } = recordingBuilder();
      const dataPlane = plane(entry.policy, createPortableSemanticExecutor({ queryBuilder: factory }) as never);
      await expect(invoke(dataPlane, entry.operation), entry.id).resolves.toMatchObject({ data: [] });
      expect(sql.length, entry.id).toBeGreaterThan(0);
    }
  });

  it('joins the target once for a belongsTo measure beside local ones', async () => {
    const { factory, sql } = recordingBuilder();
    const dataPlane = plane(undefined, createPortableSemanticExecutor({ queryBuilder: factory }) as never);
    await invoke(dataPlane, {
      kind: 'dataset', dataset: 'orders', dimensions: ['status'], measures: ['revenue', 'customer.segments'],
    });
    expect(sql).toMatchInlineSnapshot(`
      [
        "FROM shop.orders leftAnyJoin((SELECT \`creditLimit\`, \`id\`, \`regionCode\`, \`segment\`, toNullable(1) AS \`_hq_match\` FROM \`shop\`.\`customers\`), shop.orders.customerId, customer.id, customer) select(["shop.orders.status AS \`status\`"]) groupBy(["\`status\`"]) sum(shop.orders.amount, \`revenue\`) countDistinct(if(isNotNull(customer._hq_match), customer.segment, NULL), \`customer.segments\`) limit(10001)",
      ]
    `);
  });
});

describe('relationship measure visibility (RFC 0019)', () => {
  const datasets = new Map((vectors.contract.datasets as unknown as ProtocolDeploymentDatasetAnyVersion[])
    .map(dataset => [String(dataset.name), dataset]));
  const orders = datasets.get('orders')!;

  it('lists a target base measure the target entry lists, through a visible relationship', () => {
    const visible = resolveProtocolVisibleDatasetFields(
      orders, datasets, validateProtocolFieldVisibility(vectors.policies['customers-segments-only']),
    )!;
    expect([...visible.relationshipMeasures!].sort()).toEqual([
      'customer.segments', 'customer.totalCredit',
      'profile.avgPoints', 'profile.totalPoints',
    ]);
  });

  it('lists none through a relationship whose join key is hidden', () => {
    const visible = resolveProtocolVisibleDatasetFields(
      orders, datasets, validateProtocolFieldVisibility(vectors.policies['customer-key-hidden']),
    )!;
    expect([...visible.relationshipMeasures!].filter(name => name.startsWith('customer.'))).toEqual([]);
  });
});

describe('authorized projection keeps measures a join reaches', () => {
  const ordersOnly = {
    ...vectors.contract,
    datasets: vectors.contract.datasets.map(dataset => (
      dataset.name === 'orders' ? dataset : { ...dataset, endpoint: { access: { kind: 'authenticated', roles: ['admin'], scopes: [] }, tenant: { kind: 'not-required' } } }
    )),
  };
  const principal = { subject: 'u1', roles: ['analyst'], scopes: [] };

  it('keeps the selectable measures of a join-only target and drops the rest', () => {
    const { contract, queryable } = projectAuthorizedDeploymentContract(ordersOnly as never, principal);
    expect(queryable).toEqual(['orders']);
    const measures = (name: string) => (contract.datasets.find(dataset => String(dataset.name) === name)!
      .measures as readonly { name: unknown }[]).map(measure => String(measure.name)).sort();
    expect(measures('customers')).toEqual(['maxCredit', 'segments', 'vipCount']);
    expect(measures('profiles')).toEqual(['avgPoints', 'totalPoints']);
    // A hasMany target, and one only reached by a second hop, are kept so the
    // contract validates but offer nothing a published dataset can select.
    expect(measures('lines')).toEqual([]);
    expect(measures('regions')).toEqual([]);
  });

  it('lists the selectable measures in the agent-safe catalog, under their qualified names', () => {
    const { contract } = projectAuthorizedDeploymentContract(ordersOnly as never, principal);
    const catalog = projectAgentSafeCatalog(contract as never);
    const orders = catalog.datasets.find(dataset => dataset.name === 'orders')!;
    expect(orders.measures.map(measure => measure.name)).toEqual([
      'customer.maxCredit', 'customer.segments', 'customer.vipCount', 'orders',
      'profile.avgPoints', 'profile.totalPoints', 'revenue',
    ]);
  });

  it('rewrites a kept measure\'s filter on a declared filter to the field it reads', () => {
    // `tier` is a declared filter reading `segment`. Narrowing drops declared
    // filters, so a kept measure filtering on `tier` must read `segment` itself.
    const tierFiltered = {
      ...ordersOnly,
      datasets: ordersOnly.datasets.map(dataset => (dataset.name !== 'customers' ? dataset : {
        ...dataset,
        filters: [{ name: 'tier', field: 'segment', operators: ['eq'] }],
        measures: (dataset.measures as { name: string; filters?: unknown[] }[]).map(measure => (measure.name !== 'vipCount' ? measure : {
          ...measure,
          filters: [{
            kind: 'logical',
            operator: 'not',
            operand: { kind: 'comparison', operator: 'neq', left: { kind: 'reference', name: 'tier' }, right: { kind: 'literal', value: 'vip' } },
          }],
        })),
      })),
    };
    expect(() => validateProtocolDeploymentContract(tierFiltered)).not.toThrow();
    const { contract } = projectAuthorizedDeploymentContract(tierFiltered as never, principal);
    expect(() => validateProtocolDeploymentContract(contract)).not.toThrow();
    const customers = contract.datasets.find(dataset => String(dataset.name) === 'customers')!;
    expect((customers as { filters?: unknown[] }).filters).toEqual([]);
    const vipCount = customers.measures.find(measure => String(measure.name) === 'vipCount')!;
    // Only a base measure carries `filters`; a derived one has none.
    if (!('filters' in vipCount)) throw new Error('vipCount should be a base measure');
    expect(vipCount.filters).toEqual([{
      kind: 'logical',
      operator: 'not',
      operand: { kind: 'comparison', operator: 'neq', left: { kind: 'reference', name: 'segment' }, right: { kind: 'literal', value: 'vip' } },
    }]);
  });

  it('keeps only what the target entry lists under a policy', () => {
    const { contract } = projectAuthorizedDeploymentContract(ordersOnly as never, principal, {
      visibility: vectors.policies['customers-segments-only'],
    });
    const customers = contract.datasets.find(dataset => String(dataset.name) === 'customers')!;
    expect((customers.measures as readonly { name: unknown }[]).map(measure => String(measure.name))).toEqual(['segments']);
  });
});
