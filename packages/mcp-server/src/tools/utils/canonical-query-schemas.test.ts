import { describe, expect, it } from 'vitest';
import {
  dataset,
  dimension,
  measure,
} from '@hypequery/datasets';
import { buildCanonicalSemanticQuerySchemas } from '@hypequery/datasets/schemas';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { buildMCPQuerySchemas } from './canonical-query-schemas.js';
import { resolveQueryLimits } from './query-limits.js';

describe('MCP canonical query schemas', () => {
  it('uses one catalog compiler for advertised schemas and runtime parsing', () => {
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { status: dimension.string() },
      measures: { revenue: measure.sum('amount') },
    });
    const schemas = buildMCPQuerySchemas({ orders: Orders });

    expect(schemas.queryDatasetJsonSchema.properties?.dimensions.items?.enum)
      .toEqual(['status']);
    expect(schemas.queryDataset.safeParse({
      dataset: 'orders',
      dimensions: ['missing'],
    }).success).toBe(false);
    expect(schemas.manifestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(() => ListToolsResultSchema.parse({
      tools: [
        {
          name: 'query_dataset',
          description: 'Query a dataset',
          inputSchema: schemas.queryDatasetJsonSchema,
        },
      ],
    })).not.toThrow();
  });

  it('preserves generic validation for legacy metadata-only registries', () => {
    const schemas = buildMCPQuerySchemas({
      orders: { dimensions: { status: {} } },
    });

    expect(schemas.queryDataset.safeParse({
      dataset: 'orders',
      dimensions: ['status'],
    }).success).toBe(true);
    expect(schemas.queryDataset.safeParse({
      dimensions: ['status'],
    }).success).toBe(false);
  });

  it('applies configured MCP limits to exact runtime and advertised schemas', () => {
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { status: dimension.string() },
      measures: { revenue: measure.sum('amount') },
    });
    const schemas = buildMCPQuerySchemas(
      { orders: Orders },
      {
        defaultResultSize: 7,
        maxResultSize: 10,
        maxOffset: 2,
        maxDimensions: 1,
      },
    );

    expect(schemas.queryDataset.parse({
      dataset: 'orders',
      dimensions: ['status'],
    })).toMatchObject({ limit: 7 });
    expect(schemas.queryDataset.safeParse({
      dataset: 'orders',
      dimensions: ['status', 'status'],
    }).success).toBe(false);
    expect(schemas.queryDatasetJsonSchema.properties).toMatchObject({
      dimensions: { maxItems: 1 },
      limit: { maximum: 10, default: 7 },
      offset: { maximum: 2 },
    });
  });

  it('reuses the canonical schema structure and manifest hash for exact registries', () => {
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { status: dimension.string() },
      measures: { revenue: measure.sum('amount') },
    });
    const registry = {
      archivedOrders: Orders,
      orders: Orders,
    };
    const canonical = buildCanonicalSemanticQuerySchemas(registry, {
      grainField: 'grain',
      ...resolveQueryLimits(),
      having: true,
      filterGroups: true,
      relativeDates: true,
      fill: true,
      timeKey: true,
      calculations: true,
    });
    const mcp = buildMCPQuerySchemas(registry);

    expect(mcp.queryDatasetJsonSchema).toEqual(canonical.queryDatasetJsonSchema);
    expect(mcp.manifestHash).toBe(canonical.manifestHash);
  });

  it('does not silently downgrade malformed Dataset instances to legacy validation', () => {
    expect(() => buildMCPQuerySchemas({
      broken: { __type: 'dataset' },
    })).toThrow();
  });

  it('keeps exact schemas when a registry also contains a legacy entry', () => {
    const Orders = dataset('orders', {
      source: 'orders',
      dimensions: { status: dimension.string() },
      measures: { revenue: measure.sum('amount') },
    });
    const schemas = buildMCPQuerySchemas({
      orders: Orders,
      legacy: { dimensions: { arbitrary: {} } },
    });

    expect(schemas.queryDataset.safeParse({
      dataset: 'orders',
      dimensions: ['missing'],
    }).success).toBe(false);
    expect(schemas.queryDataset.safeParse({
      dataset: 'legacy',
      dimensions: ['arbitrary'],
    }).success).toBe(true);
  });
});
