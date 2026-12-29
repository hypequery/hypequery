import { describe, it, expect } from 'vitest';
import { dataset } from './dataset.js';
import { dimension } from './field.js';
import { measure } from './measure.js';
import { percentile, median, argMax as argMaxAgg, stddev as stddevAgg } from './aggregations.js';
import { createDatasetClient } from './executor.js';
import { getDatasetCatalog } from './catalog.js';
import { serializeSemanticContract } from './contract.js';
import type { QueryBuilderFactoryLike, QueryBuilderLike } from './query-builder-protocol.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const Orders = dataset('orders', {
  source: 'orders',
  timeKey: 'created_at',
  dimensions: {
    id: dimension.number(),
    status: dimension.string(),
    amount: dimension.number(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    p95Amount: measure.percentile('amount', 0.95),
    medianAmount: measure.median('amount'),
    latestAmount: measure.argMax('amount', 'createdAt'),
    firstAmount: measure.argMin('amount', 'createdAt'),
    latestStatus: measure.argMax('status', 'createdAt'),
    amountStddev: measure.stddev('amount'),
    amountVariance: measure.variance('amount'),
    completedP95: measure.percentile('amount', 0.95, {
      filters: [{ field: 'status', operator: 'eq', value: 'completed' }],
    }),
  },
});

function createSqlCapturingFactory(): { factory: QueryBuilderFactoryLike; queries: string[] } {
  const queries: string[] = [];
  function createBuilder(table: string): QueryBuilderLike {
    const state = { select: [] as string[], where: [] as string[], groupBy: [] as string[] };
    const push = (part: string) => { state.select.push(part); return builder; };
    const buildSql = () => [
      `SELECT ${state.select.join(', ')} FROM ${table}`,
      state.where.length ? `WHERE ${state.where.join(' AND ')}` : '',
      state.groupBy.length ? `GROUP BY ${state.groupBy.join(', ')}` : '',
    ].filter(Boolean).join(' ');

    const builder: QueryBuilderLike = {
      select: (args) => { state.select.push(...(Array.isArray(args) ? args : [args])); return builder; },
      sum: (c, a) => push(`SUM(${c}) AS ${a}`),
      count: (c, a) => push(`COUNT(${c}) AS ${a}`),
      countDistinct: (c, a) => push(`COUNT(DISTINCT ${c}) AS ${a}`),
      avg: (c, a) => push(`AVG(${c}) AS ${a}`),
      min: (c, a) => push(`MIN(${c}) AS ${a}`),
      max: (c, a) => push(`MAX(${c}) AS ${a}`),
      argMax: (c, arg, a) => push(`argMax(${c}, ${arg}) AS ${a}`),
      argMin: (c, arg, a) => push(`argMin(${c}, ${arg}) AS ${a}`),
      quantile: (c, level, a) => push(`quantile(${level})(${c}) AS ${a}`),
      stddev: (c, a) => push(`stddevSamp(${c}) AS ${a}`),
      variance: (c, a) => push(`varSamp(${c}) AS ${a}`),
      where: (c, op) => { state.where.push(`${c} ${op} ?`); return builder; },
      groupBy: (args) => { state.groupBy.push(...(Array.isArray(args) ? args : [args])); return builder; },
      orderBy: () => builder,
      limit: () => builder,
      offset: () => builder,
      toSQLWithParams: () => {
        const sql = buildSql();
        queries.push(sql);
        return { sql, parameters: [] };
      },
      execute: async () => [],
    };
    return builder;
  }
  return { factory: { table: (name: string) => createBuilder(name), rawQuery: async () => [] }, queries };
}

/**
 * A legacy builder that only implements the classic aggregations, so the
 * analytical methods (argMax/argMin/quantile/stddev/variance) are absent. Used
 * to prove the planner degrades gracefully with a descriptive error.
 */
function createLegacyFactory(): QueryBuilderFactoryLike {
  function createBuilder(): QueryBuilderLike {
    const builder = {
      select: () => builder,
      sum: () => builder,
      count: () => builder,
      countDistinct: () => builder,
      avg: () => builder,
      min: () => builder,
      max: () => builder,
      where: () => builder,
      groupBy: () => builder,
      orderBy: () => builder,
      limit: () => builder,
      offset: () => builder,
      toSQLWithParams: () => ({ sql: '', parameters: [] }),
      execute: async () => [],
    } as unknown as QueryBuilderLike;
    return builder;
  }
  return { table: () => createBuilder(), rawQuery: async () => [] };
}

// ---------------------------------------------------------------------------
// Helper validation
// ---------------------------------------------------------------------------

describe('analytical measure helpers', () => {
  it('normalizes median to percentile 0.5', () => {
    expect(measure.median('amount')).toMatchObject({ aggregation: 'percentile', level: 0.5 });
    expect(median('amount')).toMatchObject({ aggregation: 'percentile', level: 0.5 });
  });

  it('rejects percentile levels outside [0, 1]', () => {
    expect(() => measure.percentile('amount', 1.5)).toThrow('between 0 and 1');
    expect(() => measure.percentile('amount', -0.1)).toThrow('between 0 and 1');
    expect(() => measure.percentile('amount', Number.NaN)).toThrow('between 0 and 1');
    expect(() => percentile('amount', 2)).toThrow('between 0 and 1');
  });

  it('rejects empty argMax/argMin by-fields', () => {
    expect(() => measure.argMax('status', ' ')).toThrow('requires a "by" field');
    expect(() => argMaxAgg('status', '')).toThrow('requires a "by" field');
  });

  it('captures the by-field on argMax/argMin', () => {
    expect(measure.argMax('status', 'createdAt')).toMatchObject({ aggregation: 'argMax', field: 'status', argField: 'createdAt' });
    expect(argMaxAgg('status', 'createdAt')).toMatchObject({ aggregation: 'argMax', argField: 'createdAt' });
  });

  it('creates stddev/variance specs', () => {
    expect(measure.stddev('amount')).toMatchObject({ aggregation: 'stddev' });
    expect(stddevAgg('amount')).toMatchObject({ aggregation: 'stddev' });
  });
});

// ---------------------------------------------------------------------------
// Metric validation
// ---------------------------------------------------------------------------

describe('analytical metric validation', () => {
  it('allows percentile metrics over numeric dimensions', () => {
    expect(() => Orders.metric('p95', { measure: 'p95Amount' })).not.toThrow();
  });

  it('allows argMax metrics over numeric dimensions', () => {
    expect(() => Orders.metric('latest', { measure: 'latestAmount' })).not.toThrow();
  });

  it('rejects argMax metrics over non-numeric dimensions', () => {
    expect(() => Orders.metric('latestStatusMetric', { measure: 'latestStatus' }))
      .toThrow(/argMax\(\) requires a numeric dimension/);
  });
});

// ---------------------------------------------------------------------------
// Query-builder path SQL
// ---------------------------------------------------------------------------

describe('analytical measures on the query-builder path', () => {
  it('renders quantile, argMax, and stddev SQL with resolved columns', () => {
    const { factory } = createSqlCapturingFactory();
    const client = createDatasetClient({ queryBuilder: factory });

    const sql = client.toSQL(Orders, {
      dimensions: ['status'],
      measures: ['p95Amount', 'latestAmount', 'amountStddev'],
    });

    expect(sql).toContain('quantile(0.95)(orders.amount) AS `p95Amount`');
    // createdAt resolves to its physical column
    expect(sql).toContain('argMax(orders.amount, orders.created_at) AS `latestAmount`');
    expect(sql).toContain('stddevSamp(orders.amount) AS `amountStddev`');
    expect(sql).toContain('GROUP BY `status`');
  });

  it('wraps filtered percentile in a NULL-fallback condition', () => {
    const { factory } = createSqlCapturingFactory();
    const client = createDatasetClient({ queryBuilder: factory });

    const sql = client.toSQL(Orders, { measures: ['completedP95'] });
    expect(sql).toContain("quantile(0.95)(if((orders.status = 'completed'), orders.amount, NULL)) AS `completedP95`");
  });

  it('rejects measure filters on argMax at planning time', () => {
    const { factory } = createSqlCapturingFactory();
    const client = createDatasetClient({ queryBuilder: factory });
    const FilteredArg = dataset('filteredArg', {
      source: 'orders',
      dimensions: Orders.dimensions,
      measures: {
        // Hand-rolled definition bypasses the helper's compile-time guard.
        bad: {
          __type: 'measure_definition' as const,
          aggregation: 'argMax' as const,
          field: 'amount',
          argField: 'createdAt',
          filters: [{ field: 'status', operator: 'eq' as const, value: 'completed' }],
        },
      },
    });

    expect(() => client.toSQL(FilteredArg, { measures: ['bad'] }))
      .toThrow('Measure filters are not supported on argMax aggregations.');
  });

  it('degrades gracefully when the builder lacks analytical methods', () => {
    const client = createDatasetClient({ queryBuilder: createLegacyFactory() });

    expect(() => client.toSQL(Orders, { measures: ['latestAmount'] }))
      .toThrow('Query builder does not support argMax aggregations.');
    expect(() => client.toSQL(Orders, { measures: ['firstAmount'] }))
      .toThrow('Query builder does not support argMin aggregations.');
    expect(() => client.toSQL(Orders, { measures: ['p95Amount'] }))
      .toThrow('Query builder does not support percentile aggregations.');
    expect(() => client.toSQL(Orders, { measures: ['amountStddev'] }))
      .toThrow('Query builder does not support stddev aggregations.');
    expect(() => client.toSQL(Orders, { measures: ['amountVariance'] }))
      .toThrow('Query builder does not support variance aggregations.');
  });
});

// ---------------------------------------------------------------------------
// Catalog / contract surfacing
// ---------------------------------------------------------------------------

describe('analytical measures in catalog and contract', () => {
  it('surfaces argField and level in the catalog', () => {
    const catalog = getDatasetCatalog(Orders);
    expect(catalog.measures.p95Amount).toMatchObject({ aggregation: 'percentile', level: 0.95 });
    expect(catalog.measures.latestStatus).toMatchObject({ aggregation: 'argMax', argField: 'createdAt' });
  });

  it('surfaces argField and level in the semantic contract', () => {
    const contract = serializeSemanticContract({ orders: Orders });
    const measures = contract.datasets.orders.measures;
    expect(measures.p95Amount).toMatchObject({ aggregation: 'percentile', level: 0.95 });
    expect(measures.latestAmount).toMatchObject({ aggregation: 'argMax', argField: 'createdAt' });
    // Fields stay absent for classic aggregations, keeping existing hashes stable.
    expect('level' in measures.medianAmount ? measures.medianAmount.level : undefined).toBe(0.5);
    expect('argField' in contract.datasets.orders.measures.amountStddev).toBe(false);
  });
});
