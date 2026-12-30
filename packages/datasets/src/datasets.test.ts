import { describe, it, expect, vi } from 'vitest';
import { dataset } from './dataset.js';
import { dimension } from './field.js';
import { belongsTo, hasMany, hasOne } from './relationships.js';
import { divide, multiply, subtract, add, nullIfZero, coalesce, round, floor, ceil } from './formulas.js';
import { eq, neq, gt, gte, lt, lte, inList, notInList, between, like, desc } from './query-helpers.js';
import { measure } from './measure.js';
import { createDatasetRegistry } from './registry.js';
import { buildDatasetQueryBuilder, runDatasetQuery, validateDatasetQuery } from './dataset-query.js';
import { createDatasetClient } from './executor.js';
import { quoteSQLIdentifier } from './sql-utils.js';
import { applyFilteredAggregationExpression } from './utils/filtered-aggregation-sql.js';
import { clickhouseDatasetSqlDialect } from './utils/clickhouse-dataset-sql-dialect.js';
import type { QueryBuilderFactoryLike, QueryBuilderLike } from './query-builder-protocol.js';

// =============================================================================
// TEST FIXTURES
// =============================================================================

/** Analytical aggregation mock methods shared by the test builders below. */
function mockAnalyticalAggregations(select: string[], getBuilder: () => QueryBuilderLike) {
  return {
    argMax: (column: string, argColumn: string, alias?: string) => {
      select.push(`argMax(${column}, ${argColumn}) AS ${alias ?? `${column}_argMax`}`);
      return getBuilder();
    },
    argMin: (column: string, argColumn: string, alias?: string) => {
      select.push(`argMin(${column}, ${argColumn}) AS ${alias ?? `${column}_argMin`}`);
      return getBuilder();
    },
    quantile: (column: string, level: number, alias?: string) => {
      select.push(`quantile(${level})(${column}) AS ${alias ?? `${column}_quantile`}`);
      return getBuilder();
    },
    stddev: (column: string, alias?: string) => {
      select.push(`stddevSamp(${column}) AS ${alias ?? `${column}_stddev`}`);
      return getBuilder();
    },
    variance: (column: string, alias?: string) => {
      select.push(`varSamp(${column}) AS ${alias ?? `${column}_variance`}`);
      return getBuilder();
    },
  };
}

const Customers = dataset("customers", {
  source: "customers",
  tenantKey: "tenant_id",
  dimensions: {
    id: dimension.string(),
    tenantId: dimension.string({ column: "tenant_id" }),
    name: dimension.string({ label: "Customer Name" }),
    country: dimension.string({ label: "Country" }),
    createdAt: dimension.timestamp(),
  },
  measures: {
    customerCount: measure.count('id'),
  },
});

const Orders = dataset("orders", {
  source: "orders",
  tenantKey: "tenant_id",
  timeKey: "created_at",
  dimensions: {
    id: dimension.string(),
    tenantId: dimension.string({ column: "tenant_id" }),
    customerId: dimension.string({ column: "customer_id" }),
    country: dimension.string({ label: "Country" }),
    status: dimension.string({ label: "Order Status" }),
    amount: dimension.number({ label: "Amount" }),
    createdAt: dimension.timestamp({ label: "Created At" }),
  },
  measures: {
    revenue: measure.sum('amount'),
    orderCount: measure.count('id'),
    uniqueCustomers: measure.countDistinct('customerId'),
    completedRevenue: measure.sum('amount', {
      filters: [eq('status', 'completed')],
    }),
  },
  relationships: {
    customer: belongsTo(() => Customers, { from: "customerId", to: "id" }),
  },
  limits: {
    maxDimensions: 5,
    maxFilters: 10,
  },
});

const TENANT_CONTEXT = {
  runtime: {
    tenant: { id: "tenant-1" },
  },
} as const;

// =============================================================================
// DATASET + FIELD TESTS
// =============================================================================

describe("dataset()", () => {
  it("creates a dataset with correct properties", () => {
    expect(Orders.__type).toBe("dataset");
    expect(Orders.name).toBe("orders");
    expect(Orders.source).toBe("orders");
    expect(Orders.tenantKey).toBe("tenant_id");
    expect(Orders.timeKey).toBe("created_at");
  });

  it("stores dimension definitions", () => {
    expect(Orders.dimensions.amount.__type).toBe("field_definition");
    expect(Orders.dimensions.amount.fieldType).toBe("number");
    expect(Orders.dimensions.amount.label).toBe("Amount");
  });

  it("stores relationships", () => {
    const rel = Orders.relationships.customer;
    expect(rel.__type).toBe("relationship");
    expect(rel.kind).toBe("belongsTo");
    expect(rel.from).toBe("customerId");
    expect(rel.to).toBe("id");
    expect(rel.target()).toBe(Customers);
  });

  it("stores limits", () => {
    expect(Orders.limits?.maxDimensions).toBe(5);
    expect(Orders.limits?.maxFilters).toBe(10);
  });
});

describe("field helpers", () => {
  it("creates string field", () => {
    const f = dimension.string({ label: "Name" });
    expect(f.fieldType).toBe("string");
    expect(f.label).toBe("Name");
  });

  it("creates number field", () => {
    const f = dimension.number();
    expect(f.fieldType).toBe("number");
    expect(f.label).toBeUndefined();
  });

  it("creates boolean field", () => {
    expect(dimension.boolean().fieldType).toBe("boolean");
  });

  it("creates timestamp field", () => {
    expect(dimension.timestamp().fieldType).toBe("timestamp");
  });
});

// =============================================================================
// RELATIONSHIP TESTS
// =============================================================================

describe("relationship helpers", () => {
  it("belongsTo", () => {
    const rel = belongsTo(() => Customers, { from: "customerId", to: "id" });
    expect(rel.kind).toBe("belongsTo");
  });

  it("hasMany", () => {
    const rel = hasMany(() => Orders, { from: "id", to: "customerId" });
    expect(rel.kind).toBe("hasMany");
  });

  it("hasOne", () => {
    const rel = hasOne(() => Orders, { from: "id", to: "customerId" });
    expect(rel.kind).toBe("hasOne");
  });
});

describe("Dataset public surface", () => {
  it("does not expose dataset.query()", () => {
    expect('query' in (Orders as unknown as Record<string, unknown>)).toBe(false);
    expect(Orders.relationships.customer.target()).toBe(Customers);
  });
});

describe("dataset query helpers", () => {
  function createDatasetQueryBuilderFactory(mockData: Record<string, unknown>[] = []): QueryBuilderFactoryLike {
    function createBuilder(): QueryBuilderLike {
      const state = {
        select: [] as string[],
        where: [] as string[],
        groupBy: [] as string[],
        orderBy: [] as string[],
        limit: undefined as number | undefined,
        offset: undefined as number | undefined,
      };

      const buildSql = () => [
        `SELECT ${state.select.join(', ')} FROM orders`,
        state.where.length > 0 ? `WHERE ${state.where.join(' AND ')}` : '',
        state.groupBy.length > 0 ? `GROUP BY ${state.groupBy.join(', ')}` : '',
        state.orderBy.length > 0 ? `ORDER BY ${state.orderBy.join(', ')}` : '',
        state.limit != null ? `LIMIT ${state.limit}` : '',
        state.offset != null ? `OFFSET ${state.offset}` : '',
      ].filter(Boolean).join(' ');

      const builder: QueryBuilderLike = {
        select: (args: string | string[]) => {
          state.select.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        sum: (column: string, alias?: string) => {
          state.select.push(`SUM(${column}) AS ${alias ?? `${column}_sum`}`);
          return builder;
        },
        count: (column: string, alias?: string) => {
          state.select.push(`COUNT(${column}) AS ${alias ?? `${column}_count`}`);
          return builder;
        },
        countDistinct: (column: string, alias?: string) => {
          state.select.push(`COUNT(DISTINCT ${column}) AS ${alias ?? `${column}_countDistinct`}`);
          return builder;
        },
        avg: (column: string, alias?: string) => {
          state.select.push(`AVG(${column}) AS ${alias ?? `${column}_avg`}`);
          return builder;
        },
        min: (column: string, alias?: string) => {
          state.select.push(`MIN(${column}) AS ${alias ?? `${column}_min`}`);
          return builder;
        },
        max: (column: string, alias?: string) => {
          state.select.push(`MAX(${column}) AS ${alias ?? `${column}_max`}`);
          return builder;
        },
        ...mockAnalyticalAggregations(state.select, () => builder),
        where: (column: string, operator: string, _value: unknown) => {
          const op = operator === 'eq' ? '=' : operator;
          state.where.push(`${column} ${op} ?`);
          return builder;
        },
        groupBy: (args: string | string[]) => {
          state.groupBy.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        orderBy: (column: string, direction?: string) => {
          state.orderBy.push(`${column} ${direction ?? 'ASC'}`);
          return builder;
        },
        limit: (count: number) => {
          state.limit = count;
          return builder;
        },
        offset: (count: number) => {
          state.offset = count;
          return builder;
        },
        toSQLWithParams: () => ({
          sql: buildSql(),
          parameters: [],
        }),
        execute: vi.fn().mockResolvedValue(mockData),
      };

      return builder;
    }

    return {
      table: () => createBuilder(),
      rawQuery: vi.fn().mockResolvedValue(mockData),
    };
  }

  it("validates dataset queries and rejects explicit tenant filters under runtime tenancy", () => {
    const validation = validateDatasetQuery(Orders, {
      measures: ['revenue'],
      filters: [eq('tenantId', 'tenant-123')],
    }, {
      runtime: {
        tenant: 'tenant-123',
      },
    });

    expect(validation.valid).toBe(false);
    expect(validation.errors).toEqual([
      'Cannot filter on tenant field "tenantId" when runtime tenancy enforcement is active.',
    ]);
  });

  it("rejects tenant-keyed dataset queries without runtime tenant scoping", () => {
    const validation = validateDatasetQuery(Orders, {
      measures: ['revenue'],
    });

    expect(validation.valid).toBe(false);
    expect(validation.errors[0]).toContain('Dataset "orders" requires runtime tenant scoping.');
  });

  it("accepts shorthand runtime tenant strings", () => {
    const validation = validateDatasetQuery(Orders, {
      measures: ['revenue'],
    }, {
      runtime: {
        tenant: 'tenant-123',
      },
    });

    expect(validation.valid).toBe(true);
  });

  it("builds tenant set queries with an IN predicate", () => {
    const builder = buildDatasetQueryBuilder(Orders, {
      dimensions: ['status'],
      measures: ['revenue'],
    }, {
      builderFactory: createDatasetQueryBuilderFactory(),
      context: {
        runtime: {
          tenant: { in: ['tenant-1', 'tenant-2'] },
        },
      },
    });

    expect(builder.toSQLWithParams().sql).toContain("tenant_id in ?");
  });

  it("allows cross-tenant scope and omits tenant predicates", () => {
    const builder = buildDatasetQueryBuilder(Orders, {
      dimensions: ['status'],
      measures: ['revenue'],
    }, {
      builderFactory: createDatasetQueryBuilderFactory(),
      context: {
        runtime: {
          tenant: { scope: 'all' },
        },
      },
    });

    expect(builder.toSQLWithParams().sql).not.toContain("tenant_id");
  });

  it("builds dataset query SQL through the shared datasets planner", () => {
    const builder = buildDatasetQueryBuilder(Orders, {
      dimensions: ['status'],
      measures: ['completedRevenue'],
      filters: [eq('country', 'ES')],
      orderBy: [desc('completedRevenue')],
      limit: 5,
    }, {
      builderFactory: createDatasetQueryBuilderFactory(),
      context: {
        runtime: {
          tenant: {
            id: 'tenant-123',
          },
        },
      },
    });

    expect(builder.toSQLWithParams().sql).toContain('SELECT orders.status AS `status`, SUM(if((orders.status = \'completed\'), orders.amount, 0)) AS `completedRevenue` FROM orders');
    expect(builder.toSQLWithParams().sql).toContain('WHERE orders.tenant_id = ? AND orders.country = ?');
    expect(builder.toSQLWithParams().sql).toContain('GROUP BY `status`');
    expect(builder.toSQLWithParams().sql).toContain('ORDER BY `completedRevenue` DESC');
    expect(builder.toSQLWithParams().sql).toContain('LIMIT 5');
  });

  it("executes dataset queries and returns meta", async () => {
    const result = await runDatasetQuery(Orders, {
      measures: ['revenue'],
    }, {
      builderFactory: createDatasetQueryBuilderFactory([{ revenue: 42 }]),
      context: TENANT_CONTEXT,
    });

    expect(result.data).toEqual([{ revenue: '42' }]);
    expect(result.meta?.sql).toContain('SUM(orders.amount) AS `revenue`');
  });

  it("forwards semantic cancellation to query-builder execution", async () => {
    const baseFactory = createDatasetQueryBuilderFactory([{ revenue: 42 }]);
    const builder = baseFactory.table('orders');
    const execute = vi.spyOn(builder, 'execute');
    const abortSignal = new AbortController().signal;

    await runDatasetQuery(Orders, { measures: ['revenue'] }, {
      builderFactory: { ...baseFactory, table: () => builder },
      context: { ...TENANT_CONTEXT, abortSignal },
    });

    expect(execute).toHaveBeenCalledWith({ abortSignal });
  });

  it("reports hasMore via over-fetch and trims the extra row", async () => {
    const result = await runDatasetQuery(Orders, {
      measures: ['revenue'],
      limit: 2,
    }, {
      builderFactory: createDatasetQueryBuilderFactory([
        { revenue: 1 }, { revenue: 2 }, { revenue: 3 },
      ]),
      context: TENANT_CONTEXT,
    });

    expect(result.data).toHaveLength(2);
    expect(result.meta?.pagination).toEqual({ limit: 2, offset: 0, hasMore: true });
    // The SQL over-fetches one extra row (LIMIT limit + 1).
    expect(result.meta?.sql).toContain('LIMIT 3');
  });

  it("reports hasMore=false when fewer than limit+1 rows are returned", async () => {
    const result = await runDatasetQuery(Orders, {
      measures: ['revenue'],
      limit: 5,
      offset: 10,
    }, {
      builderFactory: createDatasetQueryBuilderFactory([{ revenue: 1 }, { revenue: 2 }]),
      context: TENANT_CONTEXT,
    });

    expect(result.data).toHaveLength(2);
    expect(result.meta?.pagination).toEqual({ limit: 5, offset: 10, hasMore: false });
  });

  it("omits pagination when no limit is set", async () => {
    const result = await runDatasetQuery(Orders, {
      measures: ['revenue'],
    }, {
      builderFactory: createDatasetQueryBuilderFactory([{ revenue: 1 }]),
      context: TENANT_CONTEXT,
    });

    expect(result.meta?.pagination).toBeUndefined();
  });
});

// =============================================================================
// FORMULA TESTS
// =============================================================================

describe("formula helpers", () => {
  it("divide", () => {
    expect(divide("a", "b").toSQL()).toBe("(a) / (b)");
  });

  it("multiply", () => {
    expect(multiply("a", "b").toSQL()).toBe("(a) * (b)");
  });

  it("subtract", () => {
    expect(subtract("a", "b").toSQL()).toBe("(a) - (b)");
  });

  it("add", () => {
    expect(add("a", "b").toSQL()).toBe("(a) + (b)");
  });

  it("nullIfZero", () => {
    expect(nullIfZero("x").toSQL()).toBe("NULLIF(x, 0)");
  });

  it("coalesce", () => {
    expect(coalesce("x", 0).toSQL()).toBe("COALESCE(x, 0)");
  });

  it("round", () => {
    expect(round("x", 2).toSQL()).toBe("ROUND(x, 2)");
  });

  it("floor", () => {
    expect(floor("x").toSQL()).toBe("FLOOR(x)");
  });

  it("ceil", () => {
    expect(ceil("x").toSQL()).toBe("CEIL(x)");
  });

  it("composition: divide(a, nullIfZero(b))", () => {
    expect(divide("revenue", nullIfZero("orders")).toSQL()).toBe(
      "(revenue) / (NULLIF(orders, 0))"
    );
  });
});

// =============================================================================
// REGISTRY TESTS
// =============================================================================

describe("DatasetRegistry", () => {
  it("registers and retrieves datasets", () => {
    const registry = createDatasetRegistry();
    registry.register(Orders);
    registry.register(Customers);

    expect(registry.has("orders")).toBe(true);
    expect(registry.get("orders")).toBe(Orders);
    expect(registry.getAll().length).toBe(2);
  });

  it("throws on duplicate registration", () => {
    const registry = createDatasetRegistry();
    registry.register(Orders);
    expect(() => registry.register(Orders)).toThrow("already registered");
  });
});

// =============================================================================
// DATASET CLIENT TESTS
// =============================================================================

describe("dataset client", () => {
  type BuilderColumnsInput = string[] | string;

  function createMockBuilderFactory(): QueryBuilderFactoryLike {
    const mockData = [
      { country: "US", totalRevenue: 5000 },
      { country: "DE", totalRevenue: 3000 },
    ];

    function createMockBuilder(): QueryBuilderLike {
      const state = {
        select: [] as string[],
        where: [] as string[],
        groupBy: [] as string[],
        orderBy: [] as string[],
        limit: undefined as number | undefined,
        offset: undefined as number | undefined,
      };

      const buildSql = () => {
        const select = state.select.length > 0
          ? state.select.join(", ")
          : "*";
        let sql = `SELECT ${select} FROM orders`;
        if (state.where.length > 0) {
          sql += ` WHERE ${state.where.join(" AND ")}`;
        }
        if (state.groupBy.length > 0) {
          sql += ` GROUP BY ${state.groupBy.join(", ")}`;
        }
        if (state.orderBy.length > 0) {
          sql += ` ORDER BY ${state.orderBy.join(", ")}`;
        }
        if (state.limit != null) {
          sql += ` LIMIT ${state.limit}`;
        }
        if (state.offset != null) {
          sql += ` OFFSET ${state.offset}`;
        }
        return sql;
      };

      const builder: QueryBuilderLike = {
        select: (args: BuilderColumnsInput) => {
          state.select.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        sum: (column: string, alias?: string) => {
          state.select.push(`SUM(${column}) AS ${alias ?? `${column}_sum`}`);
          return builder;
        },
        count: (column: string, alias?: string) => {
          state.select.push(`COUNT(${column}) AS ${alias ?? `${column}_count`}`);
          return builder;
        },
        countDistinct: (column: string, alias?: string) => {
          state.select.push(`COUNT(DISTINCT ${column}) AS ${alias ?? `${column}_countDistinct`}`);
          return builder;
        },
        avg: (column: string, alias?: string) => {
          state.select.push(`AVG(${column}) AS ${alias ?? `${column}_avg`}`);
          return builder;
        },
        min: (column: string, alias?: string) => {
          state.select.push(`MIN(${column}) AS ${alias ?? `${column}_min`}`);
          return builder;
        },
        max: (column: string, alias?: string) => {
          state.select.push(`MAX(${column}) AS ${alias ?? `${column}_max`}`);
          return builder;
        },
        ...mockAnalyticalAggregations(state.select, () => builder),
        where: (column: string, operator: string, _value: unknown) => {
          const op = operator === 'eq' ? '=' : operator;
          state.where.push(`${column} ${op} ?`);
          return builder;
        },
        groupBy: (args: BuilderColumnsInput) => {
          state.groupBy.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        orderBy: (column: string, direction?: string) => {
          state.orderBy.push(`${column} ${direction ?? 'ASC'}`);
          return builder;
        },
        limit: (count: number) => {
          state.limit = count;
          return builder;
        },
        offset: (count: number) => {
          state.offset = count;
          return builder;
        },
        toSQLWithParams: () => ({
          sql: buildSql(),
          parameters: [],
        }),
        execute: vi.fn().mockResolvedValue(mockData),
      };
      return builder;
    }

    return {
      table: (_name: string) => createMockBuilder(),
      rawQuery: vi.fn().mockResolvedValue(mockData),
    };
  }

  describe("filtered aggregation literals", () => {

    it("keeps backslashes and quotes inside filtered measure literals", () => {
      const expression = applyFilteredAggregationExpression(Orders, {
        ...measure.sum('amount'),
        filters: [eq('status', "x\\' OR 1=1 --")],
      }, 'amount', undefined, clickhouseDatasetSqlDialect);

      expect(expression).toBe("if((orders.status = 'x\\\\'' OR 1=1 --'), amount, 0)");
    });
  });

  describe("createDatasetClient()", () => {

    it("executes dataset queries through the semantic analytics", async () => {
      const builderFactory = createMockBuilderFactory();
      const analytics = createDatasetClient({ queryBuilder: builderFactory });

      const result = await analytics.execute(Orders, {
        dimensions: ["country"],
        measures: ["revenue"],
      }, TENANT_CONTEXT);

      expect(result.data).toEqual([
        { country: "US", totalRevenue: 5000 },
        { country: "DE", totalRevenue: 3000 },
      ]);
      expect(result.meta.sql).toContain("SELECT orders.country AS `country`, SUM(orders.amount) AS `revenue` FROM orders");
    });

    it("generates and validates dataset queries", () => {
      const builderFactory = createMockBuilderFactory();
      const analytics = createDatasetClient({ queryBuilder: builderFactory });

      const validation = analytics.validate(Orders, {
        dimensions: ["country"],
        measures: ["revenue"],
      }, TENANT_CONTEXT);
      const sql = analytics.toSQL(Orders, {
        dimensions: ["country"],
        measures: ["revenue"],
      }, TENANT_CONTEXT);

      expect(validation.valid).toBe(true);
      expect(sql).toContain("GROUP BY `country`");
    });
  });

  describe("validate()", () => {
    it("rejects hidden base filters for dataset queries", () => {
      const Hidden = dataset('hiddenFilters', {
        source: 'orders',
        dimensions: { secret: dimension.string({ filterable: false }) },
        measures: { rows: measure.count('secret') },
      });
      const ExposedExplicitly = dataset('explicitHiddenFilter', {
        source: 'orders',
        dimensions: { secret: dimension.string({ filterable: false }) },
        measures: { rows: measure.count('secret') },
        filters: { secret: { __type: 'filter_definition', field: 'secret' } },
      });
      const filter = [eq('secret', 'known')];
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });

      expect(validateDatasetQuery(Hidden, { measures: ['rows'], filters: filter }).valid).toBe(false);
      expect(analytics.validate(Hidden, { measures: ['rows'], filters: filter }).valid).toBe(false);
      expect(validateDatasetQuery(ExposedExplicitly, { measures: ['rows'], filters: filter }).valid).toBe(true);
      expect(analytics.validate(ExposedExplicitly, { measures: ['rows'], filters: filter }).valid).toBe(true);
    });

    it("rejects tenant-keyed queries without runtime tenant scoping", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        dimensions: ["country"],
      });

      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Dataset "orders" requires runtime tenant scoping.');
    });

    it("rejects unknown dimensions", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        dimensions: ["nonexistent"],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("Unknown dimension");
    });

    it("rejects unknown filter fields", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "nonexistent", operator: "eq", value: "x" }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
    });

    it("rejects incompatible filter values", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "amount", operator: "eq", value: "not-a-number" }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('expects a number value');
    });

    it("rejects empty arrays for in/notIn filters", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "status", operator: "in", value: [] }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('expects a non-empty array');
    });

    it("rejects malformed between filters", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "amount", operator: "between", value: [1] }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('"between" expects a two-item array');
    });

    it("rejects like on numeric fields", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "amount", operator: "like", value: "%100%" }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('"like" is only supported');
    });

    it("rejects unknown orderBy fields", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        dimensions: ["country"],
        orderBy: [{ field: "amount", direction: "desc" }],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("Unknown orderBy field");
    });

    it("rejects exceeding dimension limits", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        dimensions: ["id", "customerId", "country", "status", "amount", "createdAt"],
      }, TENANT_CONTEXT);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("Too many dimensions");
    });

    it("rejects explicit tenant filters when runtime tenancy is active", () => {
      const analytics = createDatasetClient({ queryBuilder: createMockBuilderFactory() });
      const result = analytics.validate(Orders, {
        measures: ["revenue"],
        filters: [{ field: "tenantId", operator: "eq", value: "t1" }],
      }, {
        runtime: {
          tenant: { id: "t1" },
        },
      });

      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('Cannot filter on tenant field "tenantId"');
    });
  });
});

describe("dataset SQL generation matrix", () => {
  const DerivedOrders = dataset('derived_orders', {
    source: 'orders',
    tenantKey: 'tenant_id',
    timeKey: 'created_at',
    dimensions: {
      status: dimension.string(),
      amount: dimension.number(),
      id: dimension.string(),
    },
    measures: {
      revenue: measure.sum('amount'),
      orderCount: measure.count('id'),
      averageOrderValue: measure.derived({
        uses: { revenue: 'revenue', orders: 'orderCount' },
        formula: ({ revenue, orders }) => divide(revenue, nullIfZero(orders)),
        label: 'Average order value',
      }),
    },
  });
  type BuilderColumnsInput = string[] | string;

  const MatrixOrders = dataset("matrixOrders", {
    source: "orders",
    tenantKey: "tenant_id",
    timeKey: "created_at",
    dimensions: {
      id: dimension.string(),
      tenantId: dimension.string({ column: "tenant_id" }),
      country: dimension.string({ column: "country_code" }),
      status: dimension.string(),
      amount: dimension.number(),
      customerId: dimension.string({ column: "customer_id" }),
      createdAt: dimension.timestamp({ column: "created_at" }),
      countryUpper: dimension.string({ sql: "upper(country_code)" }),
    },
    measures: {
      revenue: measure.sum("amount"),
      orderCount: measure.count("id"),
      uniqueCustomers: measure.countDistinct("customerId"),
      averageAmount: measure.avg("amount"),
      minAmount: measure.min("amount"),
      maxAmount: measure.max("amount"),
      taxedRevenue: measure.sum("amount", { sql: "amount * 1.2" }),
      completedRevenue: measure.sum("amount", {
        filters: [eq("status", "completed"), gt("amount", 10)],
      }),
    },
    limits: {
      maxResultSize: 500,
    },
  });

  function createSqlBuilderFactory(): QueryBuilderFactoryLike {
    const operatorSql: Record<string, string> = {
      eq: "=",
      neq: "!=",
      gt: ">",
      gte: ">=",
      lt: "<",
      lte: "<=",
      in: "IN",
      notIn: "NOT IN",
      between: "BETWEEN",
      like: "LIKE",
    };

    function createBuilder(source: string): QueryBuilderLike {
      const state = {
        select: [] as string[],
        where: [] as string[],
        groupBy: [] as string[],
        orderBy: [] as string[],
        limit: undefined as number | undefined,
        offset: undefined as number | undefined,
      };

      const renderWhere = (column: string, operator: string) => {
        if (operator === "between") {
          return `${column} BETWEEN ? AND ?`;
        }
        if (operator === "in" || operator === "notIn") {
          return `${column} ${operatorSql[operator]} (?)`;
        }
        return `${column} ${operatorSql[operator] ?? operator} ?`;
      };

      const buildSql = () => [
        `SELECT ${state.select.join(", ")} FROM ${source}`,
        state.where.length > 0 ? `WHERE ${state.where.join(" AND ")}` : "",
        state.groupBy.length > 0 ? `GROUP BY ${state.groupBy.join(", ")}` : "",
        state.orderBy.length > 0 ? `ORDER BY ${state.orderBy.join(", ")}` : "",
        state.limit != null ? `LIMIT ${state.limit}` : "",
        state.offset != null ? `OFFSET ${state.offset}` : "",
      ].filter(Boolean).join(" ");

      const builder: QueryBuilderLike = {
        select: (args: BuilderColumnsInput) => {
          state.select.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        sum: (column: string, alias?: string) => {
          state.select.push(`SUM(${column}) AS ${alias ?? `${column}_sum`}`);
          return builder;
        },
        count: (column: string, alias?: string) => {
          state.select.push(`COUNT(${column}) AS ${alias ?? `${column}_count`}`);
          return builder;
        },
        countDistinct: (column: string, alias?: string) => {
          state.select.push(`COUNT(DISTINCT ${column}) AS ${alias ?? `${column}_countDistinct`}`);
          return builder;
        },
        avg: (column: string, alias?: string) => {
          state.select.push(`AVG(${column}) AS ${alias ?? `${column}_avg`}`);
          return builder;
        },
        min: (column: string, alias?: string) => {
          state.select.push(`MIN(${column}) AS ${alias ?? `${column}_min`}`);
          return builder;
        },
        max: (column: string, alias?: string) => {
          state.select.push(`MAX(${column}) AS ${alias ?? `${column}_max`}`);
          return builder;
        },
        ...mockAnalyticalAggregations(state.select, () => builder),
        where: (column: string, operator: string, _value: unknown) => {
          state.where.push(renderWhere(column, operator));
          return builder;
        },
        groupBy: (args: BuilderColumnsInput) => {
          state.groupBy.push(...(Array.isArray(args) ? args : [args]));
          return builder;
        },
        orderBy: (column: string, direction?: string) => {
          state.orderBy.push(`${column} ${direction ?? "ASC"}`);
          return builder;
        },
        limit: (count: number) => {
          state.limit = count;
          return builder;
        },
        offset: (count: number) => {
          state.offset = count;
          return builder;
        },
        toSQLWithParams: () => ({ sql: buildSql(), parameters: [] }),
        execute: vi.fn().mockResolvedValue([]),
      };

      return builder;
    }

    return {
      table: createBuilder,
      rawQuery: vi.fn().mockResolvedValue([]),
    };
  }

  it("generates all dataset aggregation types with aliases and custom SQL expressions", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    const sql = analytics.toSQL(MatrixOrders, {
      dimensions: ["country", "countryUpper"],
      measures: [
        "revenue",
        "orderCount",
        "uniqueCustomers",
        "averageAmount",
        "minAmount",
        "maxAmount",
        "taxedRevenue",
      ],
    }, TENANT_CONTEXT);

    expect(sql).toContain("SELECT orders.country_code AS `country`, upper(country_code) AS `countryUpper`");
    expect(sql).toContain("SUM(orders.amount) AS `revenue`");
    expect(sql).toContain("COUNT(orders.id) AS `orderCount`");
    expect(sql).toContain("COUNT(DISTINCT orders.customer_id) AS `uniqueCustomers`");
    expect(sql).toContain("AVG(orders.amount) AS `averageAmount`");
    expect(sql).toContain("MIN(orders.amount) AS `minAmount`");
    expect(sql).toContain("MAX(orders.amount) AS `maxAmount`");
    expect(sql).toContain("SUM(amount * 1.2) AS `taxedRevenue`");
    expect(sql).toContain("GROUP BY `country`, `countryUpper`");
  });

  it("generates filtered measures, tenant scoping, time grain, ordering, limit, and offset together", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    const sql = analytics.toSQL(MatrixOrders, {
      dimensions: ["status"],
      measures: ["completedRevenue"],
      by: "month",
      filters: [eq("country", "US")],
      orderBy: [desc("completedRevenue")],
      limit: 50,
      offset: 10,
    }, {
      runtime: {
        tenant: { id: "tenant-1" },
      },
    });

    expect(sql).toContain("toStartOfMonth(toDateTime64(orders.created_at, 9, 'UTC')) AS `period`");
    expect(sql).toContain("status");
    expect(sql).toContain("SUM(if((orders.status = 'completed') AND (orders.amount > 10), orders.amount, 0)) AS `completedRevenue`");
    expect(sql).toContain("WHERE orders.tenant_id = ? AND orders.country_code = ?");
    expect(sql).toContain("GROUP BY `period`, `status`");
    expect(sql).toContain("ORDER BY `completedRevenue` DESC");
    expect(sql).toContain("LIMIT 50 OFFSET 10");
  });

  it("forwards every dataset filter operator through resolved fields", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    const sql = analytics.toSQL(MatrixOrders, {
      dimensions: ["status"],
      measures: ["revenue"],
      filters: [
        neq("status", "cancelled"),
        gt("amount", 10),
        gte("amount", 20),
        lt("amount", 100),
        lte("amount", 200),
        inList("country", ["US", "DE"]),
        notInList("status", ["fraud"]),
        between("createdAt", "2026-01-01", "2026-01-31"),
        like("status", "complete%"),
      ],
    }, TENANT_CONTEXT);

    expect(sql).toContain("status != ?");
    expect(sql).toContain("amount > ?");
    expect(sql).toContain("amount >= ?");
    expect(sql).toContain("amount < ?");
    expect(sql).toContain("amount <= ?");
    expect(sql).toContain("country_code IN (?)");
    expect(sql).toContain("status NOT IN (?)");
    expect(sql).toContain("toDateTime64(orders.created_at, 9, 'UTC') BETWEEN ? AND ?");
    expect(sql).toContain("status LIKE ?");
  });

  it("validates pagination and dataset max result limits before SQL generation", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });

    expect(analytics.validate(MatrixOrders, {
      measures: ["revenue"],
      limit: -1,
    }).errors).toContain("Invalid limit: expected a non-negative integer.");

    expect(analytics.validate(MatrixOrders, {
      measures: ["revenue"],
      offset: 1.5,
    }).errors).toContain("Invalid offset: expected a non-negative integer.");

    expect(analytics.validate(MatrixOrders, {
      measures: ["revenue"],
      limit: 501,
    }).errors).toContain("Too many results requested: 501 (max 500)");
  });

  it("rejects an unsupported time grain before SQL generation", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });

    const result = analytics.validate(MatrixOrders, {
      measures: ["revenue"],
      by: "second" as never,
    }, TENANT_CONTEXT);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Unsupported time grain \"second\". Supported: minute, hour, day, week, month, quarter, year",
    );
  });

  it("rejects inherited object properties as unsupported time grains", () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });

    const result = analytics.validate(MatrixOrders, {
      measures: ["revenue"],
      by: "toString" as never,
    }, TENANT_CONTEXT);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Unsupported time grain \"toString\". Supported: minute, hour, day, week, month, quarter, year",
    );
  });

  it('projects derived measures after grouping, before ordering and pagination', () => {
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    const sql = analytics.toSQL(DerivedOrders, {
      dimensions: ['status'],
      measures: ['averageOrderValue', 'revenue'],
      by: 'month',
      orderBy: [desc('averageOrderValue')],
      limit: 10,
      offset: 5,
    }, TENANT_CONTEXT);

    expect(sql).toContain('WITH base AS (SELECT');
    expect(sql).toContain('SUM(orders.amount) AS `revenue`');
    expect(sql).toContain('COUNT(orders.id) AS `orderCount`');
    expect(sql).toContain('WHERE orders.tenant_id = ? GROUP BY `period`, `status`)');
    expect(sql).toContain('SELECT `period`, `status`, (toFloat64(`revenue`) / NULLIF(`orderCount`, 0)) AS `averageOrderValue`, `revenue` FROM base');
    expect(sql).toContain('ORDER BY `averageOrderValue` DESC LIMIT 10 OFFSET 5');
    expect(sql.indexOf('LIMIT 10')).toBeGreaterThan(sql.indexOf('FROM base'));
  });

  it('does not expose hidden base dependencies and overfetches only after the formula', async () => {
    const builderFactory = createSqlBuilderFactory();
    const rawQuery = vi.fn().mockResolvedValue([
      { status: 'paid', averageOrderValue: 5 },
      { status: 'pending', averageOrderValue: 4 },
    ]);
    builderFactory.rawQuery = rawQuery;
    const analytics = createDatasetClient({ queryBuilder: builderFactory });
    const result = await analytics.execute(DerivedOrders, {
      dimensions: ['status'], measures: ['averageOrderValue'], limit: 1,
    }, TENANT_CONTEXT);

    expect(rawQuery).toHaveBeenCalledOnce();
    const sql = rawQuery.mock.calls[0][0] as string;
    expect(sql).toContain('SELECT `status`, (toFloat64(`revenue`) / NULLIF(`orderCount`, 0)) AS `averageOrderValue` FROM base LIMIT 2');
    expect(sql).not.toContain('LIMIT 2)');
    expect(result.data).toEqual([{ status: 'paid', averageOrderValue: '5' }]);
    expect(result.meta.pagination).toEqual({ limit: 1, offset: 0, hasMore: true });
  });

  it('does not mistake a base measure named constructor for a derived measure', () => {
    const ConstructorOrders = dataset('constructor_orders', {
      source: 'orders',
      dimensions: { amount: dimension.number() },
      measures: {
        constructor: measure.sum('amount'),
        twice: measure.derived({
          uses: { amount: 'constructor' },
          formula: ({ amount }) => add(amount, amount),
        }),
      },
    });
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    expect(analytics.toSQL(ConstructorOrders, { measures: ['constructor'] }))
      .toBe('SELECT SUM(orders.amount) AS `constructor` FROM orders');
  });

  it('escapes backslashes in derived formula string literals', () => {
    const StringOrders = dataset('string_orders', {
      source: 'orders',
      dimensions: { amount: dimension.number() },
      measures: {
        revenue: measure.sum('amount'),
        fallback: measure.derived({
          uses: { revenue: 'revenue' },
          formula: ({ revenue }) => ({
            __type: 'formula_expr',
            expression: {
              kind: 'function', name: 'coalesce',
              args: [{ kind: 'ref', name: revenue }, { kind: 'literal', value: 'a\\nb' }],
            },
            toSQL: () => '',
          }),
        }),
      },
    });
    const analytics = createDatasetClient({ queryBuilder: createSqlBuilderFactory() });
    expect(analytics.toSQL(StringOrders, { measures: ['fallback'] }))
      .toContain("COALESCE(`revenue`, 'a\\\\nb')");
  });
});

describe("quoteSQLIdentifier()", () => {
  it("quotes identifiers with backticks for ClickHouse", () => {
    expect(quoteSQLIdentifier("col")).toBe("`col`");
    expect(quoteSQLIdentifier("tenant_id")).toBe("`tenant_id`");
  });

  it("escapes embedded backticks by doubling them", () => {
    expect(quoteSQLIdentifier("we`ird")).toBe("`we``ird`");
  });
});
