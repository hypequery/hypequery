import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildClientContractQuerySchemas } from './query-schema.js';
const directory = new URL('../../../../specs/security-protocol/fixtures/client-contract-v1/', import.meta.url);
const success = JSON.parse(readFileSync(new URL('success.json', directory), 'utf8')) as {id: string; value: unknown}[];
const queries = [...JSON.parse(readFileSync(new URL('queries.json', directory), 'utf8')), ...JSON.parse(readFileSync(new URL('query-rejections.json', directory), 'utf8'))] as {
  id: string; contract: string; endpoint: string; input: Record<string, unknown>; error?: string; path?: string; transport?: string;
}[];
const compiled = Object.fromEntries(success.map(item => [item.id, buildClientContractQuerySchemas(item.value)]));
const metricEndpoints = new Set(success.flatMap(item => (item.value as { endpoints: { id: string; kind: string }[] }).endpoints
  .filter(endpoint => endpoint.kind === 'metric').map(endpoint => `${item.id}/${endpoint.id}`)));
const datasetQueries = queries.filter(test => !metricEndpoints.has(`${test.contract}/${test.endpoint}`));
describe('client descriptor query compiler', () => {
  it('reads metric endpoints but builds no schema for them', () => {
    expect(metricEndpoints.size).toBeGreaterThan(0);
    for (const key of metricEndpoints) {
      const [contract, endpoint] = key.split('/');
      expect(compiled[contract].endpoints.has(endpoint)).toBe(false);
    }
  });
  it.each(datasetQueries)('agrees with the strict shared query profile: $id', test => {
    const schemas = compiled[test.contract];
    const schema = test.transport === 'mcp' ? schemas.queryDataset : schemas.endpoints.get(test.endpoint)?.http;
    expect(schema?.safeParse(test.input).success ?? false).toBe(!test.error);
  });
  it.each(datasetQueries.filter(test => test.error && test.transport !== 'mcp' && compiled[test.contract].endpoints.has(test.endpoint)))('reports where $id failed', test => {
    const result = compiled[test.contract].endpoints.get(test.endpoint)?.http.safeParse(test.input);
    const expected = test.path!.split('/').slice(1).map(part => /^\d+$/.test(part) ? Number(part) : part);
    expect(result?.error?.issues.map(issue => issue.path)).toEqual([expected]);
  });
  it('keeps an empty tool schema uncallable', () => {
    const schemas = compiled.empty;
    for (const value of [{}, { dataset: 'orders' }, { dataset: 'orders', metric: 'ordersRevenue' }]) {
      expect(schemas.queryDataset.safeParse(value).success).toBe(false);
    }
    expect(schemas.queryDatasetJsonSchema).toMatchObject({ type: 'object', required: ['dataset'], properties: { dataset: { not: {} } } });
  });
  it('emits typed JSON filter values rather than unknown values', () => {
    const schema = compiled.build.endpoints.get('orders')!.httpJsonSchema;
    const filters = schema.properties!.filters.items!;
    const clauses = filters.anyOf!;
    const numeric = clauses.find(item => item.properties?.field?.const === 'amount' && item.properties?.operator?.const === 'eq');
    expect(numeric?.properties?.value).toMatchObject({ type: 'number' });
    expect(schema).toMatchObject({ additionalProperties: false });
    expect(compiled.build.manifestHash).toBe(compiled.build.contract.contentHash);
  });
  it('rejects accessors without invoking them', () => {
    const schema = compiled.build.endpoints.get('orders')!.http;
    let calls = 0;
    const getter = Object.defineProperty({}, 'limit', { enumerable: true, get: () => { calls++; return 1; } });
    const throwing = Object.defineProperty({}, 'limit', { enumerable: true, get: () => { throw new Error('boom'); } });
    expect(schema.safeParse(getter).success).toBe(false);
    expect(() => schema.safeParse(throwing)).not.toThrow();
    expect(schema.safeParse(throwing).success).toBe(false);
    expect(compiled.build.queryDataset.safeParse(Object.defineProperty({ dataset: 'orders' }, 'limit', {
      enumerable: true, get: () => { throw new Error('boom'); },
    })).success).toBe(false);
    expect(calls).toBe(0);
  });
  it('runs dependent checks beyond the exported structural JSON schema', () => {
    const schema = compiled.build.endpoints.get('orders')!.http;
    for (const input of [{ dimensions: ['country', 'country'] }, { measures: ['orderCount'], having: [{ measure: 'revenue', operator: 'gt', value: 1 }] },
      { orderBy: [{ field: 'country', direction: 'asc' }] }, { timezone: 'Invalid/Timezone' }]) {
      expect(schema.safeParse(input).success).toBe(false);
    }
  });
});

describe('MCP transport schemas', () => {
  const schemas = compiled.build;
  const maxLimit = schemas.contract.endpoints.find(endpoint => endpoint.id === 'orders')!.limits.maxLimit;

  it('advertise the endpoint maximum instead of clamping an agent silently', () => {
    expect(schemas.queryDataset.safeParse({ dataset: 'orders', limit: maxLimit }).success).toBe(true);
    const over = schemas.queryDataset.safeParse({ dataset: 'orders', limit: maxLimit + 1 });
    expect(over.success).toBe(false);
    expect(JSON.stringify(schemas.queryDatasetJsonSchema)).toContain(`"maximum":${maxLimit}`);
    // HTTP keeps clamping, as both servers do.
    expect(schemas.endpoints.get('orders')!.http.safeParse({ limit: maxLimit + 1 }).success).toBe(true);
  });

});

describe('shared MCP tool schema fixture', () => {
  // Python's MCP server emits these same bytes from the same descriptors;
  // regenerate deliberately with `vitest -u` and review the diff.
  it('pins query tool schemas for every success descriptor', async () => {
    const manifest = Object.fromEntries(success.map(item => [item.id, {
      manifestHash: compiled[item.id].manifestHash,
      query_dataset: compiled[item.id].queryDatasetJsonSchema,
    }]));
    await expect(`${JSON.stringify(manifest, null, 2)}\n`)
      .toMatchFileSnapshot(new URL('../../../../specs/mcp/tool-schemas-v1.json', import.meta.url).pathname);
  });
});
