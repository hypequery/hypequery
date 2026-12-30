import { describe, it, expect, vi, afterEach } from 'vitest';
import { createAPI } from '../../server/create-api.js';
import {
  dataset,
  dimension,
  measure,
  divide,
  nullIfZero,
  serializeSemanticContract,
  type QueryBuilderLike,
  type QueryBuilderFactoryLike,
} from '@hypequery/datasets';
import type { ServeRequest } from '../../types.js';
import type { ServeQueryEvent } from '../../query-logger.js';

// =============================================================================
// FIXTURES
// =============================================================================

const Orders = dataset("orders", {
  source: "orders",
  timeKey: "created_at",
  dimensions: {
    id: dimension.string(),
    customerId: dimension.string(),
    country: dimension.string({ label: "Country" }),
    status: dimension.string({ label: "Order Status" }),
    amount: dimension.number({ label: "Amount" }),
    createdAt: dimension.timestamp(),
  },
  measures: {
    revenue: measure.sum('amount', { label: "Revenue" }),
    count: measure.count('id', { label: "Order Count" }),
    avgOrderValue: measure.derived({
      uses: { revenue: 'revenue', orderCount: 'count' },
      formula: ({ revenue, orderCount }) => divide(revenue, nullIfZero(orderCount)),
    }),
  },
  filters: {
    status: {
      __type: 'filter_definition',
      field: 'status',
      operators: ['eq'],
    },
  },
  limits: {
    maxDimensions: 5,
  },
});

const TenantOrders = dataset("tenantOrders", {
  source: "orders",
  tenantKey: "tenant_id",
  timeKey: "created_at",
  dimensions: {
    id: dimension.string(),
    customerId: dimension.string(),
    country: dimension.string({ label: "Country" }),
    status: dimension.string({ label: "Order Status" }),
    amount: dimension.number({ label: "Amount" }),
    createdAt: dimension.timestamp(),
  },
  measures: {
    revenue: measure.sum('amount', { label: "Revenue" }),
    count: measure.count('id', { label: "Order Count" }),
  },
  filters: {
    status: {
      __type: 'filter_definition',
      field: 'status',
      operators: ['eq'],
    },
  },
  limits: {
    maxDimensions: 5,
  },
});

const OrdersWithAliases = dataset("ordersWithAliases", {
  source: "orders",
  timeKey: "created_at",
  dimensions: {
    createdAt: dimension.timestamp({ column: "created_at" }),
    countryCode: dimension.string({ column: "country_code" }),
    amount: dimension.number(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
});

const OrdersWithTenantFilter = dataset("ordersWithTenantFilter", {
  source: "orders",
  tenantKey: "tenant_id",
  timeKey: "created_at",
  dimensions: {
    id: dimension.string(),
    tenantId: dimension.string({ column: "tenant_id" }),
    amount: dimension.number(),
  },
  measures: {
    revenue: measure.sum('amount'),
  },
  filters: {
    tenantId: {
      __type: 'filter_definition',
      field: 'tenantId',
      operators: ['eq'],
    },
  },
});

const BASE_PATH = "/api/analytics";

type SemanticResponseBody = {
  data?: unknown;
  meta?: {
    sql?: string;
    timingMs?: number;
    tenant?: string;
    rowCount?: number;
    pagination?: {
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  };
  error?: {
    type?: string;
    message: string;
    details?: {
      issues?: Array<{
        path?: Array<string | number>;
        message?: string;
      }>;
    };
  };
};

type OpenApiOperation = {
  requestBody: {
    content: Record<string, {
      schema: {
        properties: Record<string, unknown>;
      };
    }>;
  };
};

type OpenApiDocument = {
  paths: Record<string, {
    post?: OpenApiOperation;
  }>;
};

type TestAuth = {
  tenantId?: string;
  userId?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSemanticResponseBody(value: unknown): value is SemanticResponseBody {
  return isRecord(value);
}

function semanticBody(response: { body: unknown }): SemanticResponseBody {
  if (!isSemanticResponseBody(response.body)) {
    throw new Error('Expected response body to be an object.');
  }

  return response.body;
}

function isOpenApiDocument(value: unknown): value is OpenApiDocument {
  return isRecord(value) && isRecord(value.paths);
}

function openApiDocument(response: { body: unknown }): OpenApiDocument {
  if (!isOpenApiDocument(response.body)) {
    throw new Error('Expected OpenAPI response body to contain paths.');
  }

  return response.body;
}

function stringValue(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`Expected string value, received ${typeof value}.`);
  }

  return value;
}

function requiredTenantId(auth: TestAuth): string {
  if (!auth.tenantId) {
    throw new Error('Expected tenantId in test auth context.');
  }

  return auth.tenantId;
}

function optionalTenantId(auth: TestAuth): string | undefined {
  return auth.tenantId;
}

function createRequest(overrides: Partial<ServeRequest> = {}): ServeRequest {
  const path = overrides.path ?? "/";
  const normalized = path.startsWith(BASE_PATH)
    ? path
    : `${BASE_PATH}${path.startsWith("/") ? path : `/${path}`}`;
  return {
    method: overrides.method ?? "POST",
    headers: overrides.headers ?? { 'content-type': 'application/json' },
    query: overrides.query ?? {},
    ...overrides,
    path: normalized,
  };
}

function createMockBuilderFactory(
  mockDataOverride?: Array<Record<string, unknown>>,
): QueryBuilderFactoryLike & { _calls: Record<string, unknown[][]> } {
  const calls: Record<string, unknown[][]> = {};
  const track = (name: string, ...args: unknown[]) => {
    calls[name] = calls[name] || [];
    calls[name].push(args);
  };

  const mockData = mockDataOverride ?? [
    { country: "US", totalRevenue: 5000 },
    { country: "DE", totalRevenue: 3000 },
  ];

  function createMockBuilder(source: string): QueryBuilderLike {
    const state: {
      source: string;
      select: string[];
      where: string[];
      groupBy: string[];
      orderBy: string[];
      limit?: number;
      offset?: number;
    } = {
      source,
      select: [],
      where: [],
      groupBy: [],
      orderBy: [],
    };

    const buildSql = () => [
      `SELECT ${state.select.join(', ')} FROM ${state.source}`,
      state.where.length > 0 ? `WHERE ${state.where.join(' AND ')}` : '',
      state.groupBy.length > 0 ? `GROUP BY ${state.groupBy.join(', ')}` : '',
      state.orderBy.length > 0 ? `ORDER BY ${state.orderBy.join(', ')}` : '',
      state.limit != null ? `LIMIT ${state.limit}` : '',
      state.offset != null ? `OFFSET ${state.offset}` : '',
    ].filter(Boolean).join(' ');

    const builder: QueryBuilderLike = {
      select: (columns: string[] | string) => {
        track('select', columns);
        state.select.push(...(Array.isArray(columns) ? columns : [columns]));
        return builder;
      },
      sum: (column: string, alias?: string) => {
        track('sum', column, alias);
        state.select.push(`SUM(${column}) AS ${alias ?? `${column}_sum`}`);
        return builder;
      },
      count: (column: string, alias?: string) => {
        track('count', column, alias);
        state.select.push(`COUNT(${column}) AS ${alias ?? `${column}_count`}`);
        return builder;
      },
      countDistinct: (column: string, alias?: string) => {
        track('countDistinct', column, alias);
        state.select.push(`COUNT(DISTINCT ${column}) AS ${alias ?? `${column}_countDistinct`}`);
        return builder;
      },
      avg: (column: string, alias?: string) => {
        track('avg', column, alias);
        state.select.push(`AVG(${column}) AS ${alias ?? `${column}_avg`}`);
        return builder;
      },
      min: (column: string, alias?: string) => {
        track('min', column, alias);
        state.select.push(`MIN(${column}) AS ${alias ?? `${column}_min`}`);
        return builder;
      },
      max: (column: string, alias?: string) => {
        track('max', column, alias);
        state.select.push(`MAX(${column}) AS ${alias ?? `${column}_max`}`);
        return builder;
      },
      where: (column: string, operator: string, value: unknown) => {
        track('where', column, operator, value);
        const sqlOperator = operator === 'eq' ? '=' : operator;
        state.where.push(`${column} ${sqlOperator} ?`);
        return builder;
      },
      groupBy: (columns: string | string[]) => {
        track('groupBy', columns);
        state.groupBy.push(...(Array.isArray(columns) ? columns : [columns]));
        return builder;
      },
      orderBy: (column: string, direction?: 'ASC' | 'DESC') => {
        track('orderBy', column, direction);
        state.orderBy.push(`${column} ${direction ?? 'ASC'}`);
        return builder;
      },
      limit: (count: number) => {
        track('limit', count);
        state.limit = count;
        return builder;
      },
      offset: (count: number) => {
        track('offset', count);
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
    _calls: calls,
    table: (name: string) => {
      track('table', name);
      return createMockBuilder(name);
    },
    rawQuery: vi.fn((sql: string, params?: unknown[]) => {
      track('rawQuery', sql, params);
      return Promise.resolve(mockData);
    }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// TESTS
// =============================================================================

describe("Serve integration — datasets", () => {
  describe("createAPI with datasets", () => {
    it("throws if queryBuilder is missing when datasets are provided", () => {
      expect(() =>
        createAPI({
          datasets: { orders: Orders },
        })
      ).toThrow("queryBuilder");
    });

    it("reads the query builder from a context function's db", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        context: () => ({ db: factory }),
        datasets: { orders: Orders },
      });

      const data = await api.handler(
        createRequest({ path: "/datasets/orders/query", method: "POST", body: { dimensions: ["country"], measures: ["revenue"] } })
      );

      expect(data.status).toBe(200);
    });

    it("fails MCP startup when the builder only exists per request", () => {
      const mcpSource = (api: object) =>
        (api as Record<symbol, { resolveAnalytics: () => unknown }>)[Symbol.for("hypequery.mcp-source.v1")];
      const factory = createMockBuilderFactory();

      const perRequest = createAPI({ context: () => ({ db: factory }), datasets: { orders: Orders } });
      const fixed = createAPI({ context: { db: factory }, datasets: { orders: Orders } });

      expect(() => mcpSource(perRequest).resolveAnalytics()).toThrow(/Pass `queryBuilder` to serve\(\)/);
      expect(mcpSource(fixed).resolveAnalytics()).toBeDefined();
    });

    it("rejects a request whose context function returns no db", async () => {
      const base = createMockBuilderFactory();
      let executions = 0;
      const factory = {
        ...base,
        table: (name: string) => {
          const builder = base.table(name);
          const execute = builder.execute.bind(builder);
          builder.execute = (...args: Parameters<typeof execute>) => {
            executions += 1;
            return execute(...args);
          };
          return builder;
        },
      };
      const api = createAPI({
        context: ({ request }) => (request.headers["x-db"] ? { db: factory } : {}),
        datasets: { orders: Orders },
      });
      const request = (headers: Record<string, string>) => api.handler(
        createRequest({ path: "/datasets/orders/query", method: "POST", body: { measures: ["revenue"], dimensions: ["country"] }, headers })
      );

      expect((await request({ "x-db": "1" })).status).toBe(200);
      const missing = await request({});

      // Never falls back to the builder an earlier request supplied.
      expect(missing.status).toBe(500);
      expect(executions).toBe(1);
    });

    it("creates API with both queries and datasets", () => {
      const api = createAPI({
        queries: {
          ping: { query: async () => ({ ok: true }) },
        },
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      expect(api).toBeDefined();
    });
  });

  it("refuses the removed metrics option instead of serving without it", () => {
    expect(() => createAPI({ metrics: {}, queryBuilder: createMockBuilderFactory() } as never))
      .toThrow(/`metrics` was removed .*`measures`/);
  });

  describe("manifest()", () => {
    it("maps queries and datasets to full method + path", () => {
      const api = createAPI({
        queries: {
          ping: { query: async () => ({ ok: true }) },
        },
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const manifest = api.manifest();

      // Plain queries default to GET under /queries.
      expect(manifest.ping).toEqual({
        method: "GET",
        path: "/api/analytics/queries/ping",
      });
      // Datasets are keyed `dataset:<name>` and POST under /datasets/<name>/query.
      expect(manifest["dataset:orders"]).toEqual({
        method: "POST",
        path: "/api/analytics/datasets/orders/query",
      });
    });

    it("respects a custom basePath", () => {
      const api = createAPI({
        basePath: "/v1/analytics",
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      expect(api.manifest()["dataset:orders"]).toEqual({
        method: "POST",
        path: "/v1/analytics/datasets/orders/query",
      });
    });

    it("excludes internal openapi and docs routes", () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const keys = Object.keys(api.manifest());
      expect(keys).toEqual(["dataset:orders"]);
    });

    it("prefers an explicit api.route() registration over the convention route", () => {
      const api = createAPI({
        queries: {
          busiestRoutes: { query: async () => [] },
        },
        queryBuilder: createMockBuilderFactory(),
      });

      // Before registering, the manifest names the auto GET convention route.
      expect(api.manifest().busiestRoutes).toEqual({
        method: "GET",
        path: "/api/analytics/queries/busiestRoutes",
      });

      api.route("/busiest-routes", api.queries.busiestRoutes, { method: "POST" });

      // Clients must be pointed at the route the author declared, not the one
      // the runtime generated. Sending the convention route here made
      // `useQuery('busiestRoutes')` issue a GET the server rejects.
      expect(api.manifest().busiestRoutes).toEqual({
        method: "POST",
        path: "/api/analytics/busiest-routes",
      });
    });

    it("keeps explicit routes scoped to the matching endpoint identity", () => {
      const api = createAPI({
        queries: {
          orders: { query: async () => [] },
        },
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      api.route("/custom-orders", api.queries["dataset:orders"], { method: "POST" });

      expect(api.manifest().orders).toEqual({
        method: "GET",
        path: "/api/analytics/queries/orders",
      });
      expect(api.manifest()["dataset:orders"]).toEqual({
        method: "POST",
        path: "/api/analytics/custom-orders",
      });
    });

    it("applies basePath to explicitly registered routes", () => {
      const api = createAPI({
        basePath: "/v1/analytics",
        queries: { ping: { query: async () => ({ ok: true }) } },
        queryBuilder: createMockBuilderFactory(),
      });

      api.route("/health", api.queries.ping, { method: "POST" });

      expect(api.manifest().ping).toEqual({
        method: "POST",
        path: "/v1/analytics/health",
      });
    });

    it("keeps the first explicit registration when an endpoint is routed twice", () => {
      const api = createAPI({
        queries: { ping: { query: async () => ({ ok: true }) } },
        queryBuilder: createMockBuilderFactory(),
      });

      api.route("/health", api.queries.ping, { method: "POST" });
      api.route("/healthz", api.queries.ping, { method: "POST" });

      // Both routes are live; the manifest can only name one, so it stays on the
      // first so regenerating it is deterministic.
      expect(api.manifest().ping).toEqual({
        method: "POST",
        path: "/api/analytics/health",
      });
    });

    it("falls back to the endpoint's own method when route() omits one", () => {
      const api = createAPI({
        queries: { ping: { query: async () => ({ ok: true }) } },
        queryBuilder: createMockBuilderFactory(),
      });

      api.route("/health", api.queries.ping);

      expect(api.manifest().ping).toEqual({
        method: "GET",
        path: "/api/analytics/health",
      });
    });
  });

  describe("dataset endpoints", () => {

    it("applies a default limit to unbounded dataset queries", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"], dimensions: ["country"] },
          headers: {
            'content-type': 'application/json',
            'x-include-meta': 'true',
          },
        })
      );

      expect(response.status).toBe(200);
      // No limit sent → defaults to 1000 (parity with dataset endpoints).
      expect(semanticBody(response).meta.pagination?.limit).toBe(1000);
    });
  });

  describe("meta / envelope", () => {
    it("excludes meta by default", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"] },
        })
      );

      expect(semanticBody(response).meta).toBeUndefined();
    });
  });

  describe("tenant injection", () => {

    it("rejects explicit tenant filters on dataset endpoints when runtime tenancy is active", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: OrdersWithTenantFilter },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"],
            filters: [{ field: "tenantId", operator: "eq", value: "tenant-123" }],
          },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(400);
      expect(semanticBody(response).error.message).toContain('Cannot filter on tenant field "tenantId"');
    });

    it("uses the dataset tenantKey for semantic endpoints even when Serve auto-inject has a different column", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: TenantOrders },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
          column: 'organization_id',
          mode: 'auto-inject',
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"], dimensions: ["country"] },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(200);
      expect(factory._calls['where']).toContainEqual(['orders.tenant_id', 'eq', 'tenant-123']);
      expect(factory._calls['where']).not.toContainEqual(['organization_id', 'eq', 'tenant-123']);
    });

    it("does not warn about manual tenant mode for generated dataset endpoints", async () => {
      const factory = createMockBuilderFactory();
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
      const api = createAPI({
        datasets: { orders: TenantOrders },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
          column: 'tenant_id',
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"] },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(200);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("per-dataset overrides", () => {

    it("applies per-dataset auth", async () => {
      const api = createAPI({
        datasets: {
          orders: {
            dataset: Orders,
            auth: async () => null, // always reject
          },
        },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"] },
        })
      );

      expect(response.status).toBe(401);
    });

    it("applies per-dataset tenant overrides", async () => {
      const api = createAPI({
        datasets: {
          orders: {
            dataset: Orders,
            tenant: { required: false },
          },
        },
        queryBuilder: createMockBuilderFactory(),
        auth: async () => ({ userId: "user-123" }),
        tenant: {
          extract: optionalTenantId,
          required: true,
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"] },
        })
      );

      expect(response.status).toBe(200);
    });
  });

  describe("semantic auth overrides", () => {
    it("inherits global auth when auth is null", async () => {
      const api = createAPI({
        auth: async ({ request }) => request.headers.authorization === "Bearer valid"
          ? { userId: "user-123" }
          : null,
        datasets: {
          orders: { dataset: Orders, auth: null },
        },
        queryBuilder: createMockBuilderFactory(),
      });

      const datasetRequest = (authorized: boolean) => api.handler(createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"] },
        ...(authorized ? { headers: { authorization: "Bearer valid" } } : {}),
      }));

      expect((await datasetRequest(false)).status).toBe(401);
      expect((await datasetRequest(true)).status).toBe(200);
    });

    it("uses requiresAuth false as the explicit public override", async () => {
      const api = createAPI({
        auth: async () => null,
        datasets: {
          orders: { dataset: Orders, requiresAuth: false },
        },
        queryBuilder: createMockBuilderFactory(),
      });

      const datasetResponse = await api.handler(createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"] },
      }));

      expect(datasetResponse.status).toBe(200);
    });

    it("requires authentication when semantic entries declare roles", async () => {
      const api = createAPI({
        auth: async () => null,
        datasets: {
          orders: {
            dataset: Orders,
            requiresAuth: false,
            requiredRoles: ["admin"],
          },
        },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"] },
      }));

      expect(response.status).toBe(401);
    });
  });

  describe("OpenAPI", () => {

    it("enumerates dataset dimension, measure, and filter fields", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({ path: "/openapi.json", method: "GET" }),
      );

      const doc = openApiDocument(response);
      const schema = doc.paths["/api/analytics/datasets/orders/query"]
        .post!.requestBody.content["application/json"].schema as any;

      expect(schema.properties.dimensions.items.enum).toEqual(
        expect.arrayContaining(["country", "status"]),
      );
      expect(schema.properties.measures.items.enum).toEqual(
        expect.arrayContaining(["revenue", "count"]),
      );
      const filterItems = schema.properties.filters.items;
      const filterFields = (filterItems.anyOf ?? [filterItems])
        .flatMap((variant: any) => variant.properties.field.enum);
      expect(filterFields).toEqual(expect.arrayContaining([
        "id", "customerId", "country", "status", "amount", "createdAt",
      ]));
    });
  });

  describe("describe()", () => {
    it("includes dataset endpoints in describe output", () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const description = api.describe();
      const datasetEndpoints = description.queries.filter(q => q.tags.includes("datasets"));
      expect(datasetEndpoints.length).toBeGreaterThan(0);
    });
  });

  describe("queryLogger", () => {
    it("emits events for dataset endpoint execution", async () => {
      const events: ServeQueryEvent[] = [];
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      api.queryLogger.on((event) => events.push(event));

      await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"] },
        })
      );

      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events[0].status).toBe("started");
      expect(events[events.length - 1].status).toBe("completed");
    });
  });

  // ===========================================================================
  // queryBuilder path (new)
  // ===========================================================================

  describe("queryBuilder config path", () => {

    it("rejects disallowed filter operators before builder execution", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"],
            filters: [{ field: "status", operator: "like", value: "%complete%" }],
          },
        })
      );

      expect(response.status).toBe(400);
      expect(semanticBody(response).error.message).toBe('Request validation failed');
      expect(factory._calls['where']).toBeUndefined();
    });

    it("applies time graining via builder.select() with grain function", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["revenue"], by: "month" },
        })
      );

      // Should select with toStartOfMonth expression
      expect(factory._calls['select']).toBeDefined();
      const selectArgs = factory._calls['select'][0][0];
      expect(selectArgs).toContain("toStartOfMonth(toDateTime64(orders.created_at, 9, 'UTC')) AS `period`");
    });

    it("handles derived measures through a base CTE", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { measures: ["avgOrderValue"], dimensions: ["country"] },
        })
      );

      expect(response.status).toBe(200);
      // Derived measures fall back to rawQuery for the outer CTE query
      expect(factory.rawQuery).toHaveBeenCalled();
      const sql = stringValue(factory._calls['rawQuery'][0][0]);
      expect(sql).toContain("WITH base AS");
      expect(sql).toContain("NULLIF(`count`, 0)");
    });

    it("executes dataset queries via builder.execute() and returns dataset rows", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000, count: 12 },
        { country: "DE", revenue: 3000, count: 8 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue", "count"],
          },
        })
      );

      expect(response.status).toBe(200);
      expect(semanticBody(response).data).toEqual([
        { country: "US", revenue: "5000", count: "12" },
        { country: "DE", revenue: "3000", count: "8" },
      ]);
      expect(factory._calls['table'][0]).toEqual(['orders']);
      expect(factory._calls['select'][0][0]).toContain('orders.country AS `country`');
      expect(factory._calls['sum']).toContainEqual(['orders.amount', '`revenue`']);
      expect(factory._calls['count']).toContainEqual(['orders.id', '`count`']);
      expect(factory._calls['groupBy'][0][0]).toContain('`country`');
    });

    it("preserves omitted measures as the all-measures dataset query", async () => {
      const factory = createMockBuilderFactory([
        { revenue: 5000, count: 12 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {},
        })
      );

      expect(response.status).toBe(200);
      expect(factory._calls['sum']).toContainEqual(['orders.amount', '`revenue`']);
      expect(factory._calls['count']).toContainEqual(['orders.id', '`count`']);
    });

    it("returns request validation errors for invalid dataset fields", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["nonexistent_field"],
            measures: ["revenue"],
          },
        })
      );

      expect(response.status).toBe(400);
      expect(semanticBody(response).error.type).toBe("VALIDATION_ERROR");
      expect(semanticBody(response).error.message).toBe("Request validation failed");
      expect(semanticBody(response).error.details?.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["dimensions", 0] }),
        ]),
      );
    });

    it("executes dataset queries with aliases and time grain and preserves returned row shape", async () => {
      const factory = createMockBuilderFactory([
        { period: "2025-01-01", countryCode: "US", revenue: 5000 },
        { period: "2025-01-01", countryCode: "DE", revenue: 3000 },
      ]);
      const api = createAPI({
        datasets: { ordersWithAliases: OrdersWithAliases },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/ordersWithAliases/query",
          method: "POST",
          body: {
            dimensions: ["countryCode"],
            measures: ["revenue"],
            by: "month",
          },
        })
      );

      expect(response.status).toBe(200);
      // Dimensions keep their driver shape; only measures are normalized.
      expect(semanticBody(response).data).toEqual([
        { period: "2025-01-01", countryCode: "US", revenue: "5000" },
        { period: "2025-01-01", countryCode: "DE", revenue: "3000" },
      ]);
      const selectArgs = factory._calls['select'][0][0];
      expect(selectArgs).toContain("toStartOfMonth(toDateTime64(orders.created_at, 9, 'UTC')) AS `period`");
      expect(selectArgs).toContain('orders.country_code AS `countryCode`');
      expect(factory._calls['sum']).toContainEqual(['orders.amount', '`revenue`']);
      expect(factory._calls['groupBy'][0][0]).toContain('`period`');
      expect(factory._calls['groupBy'][0][0]).toContain('`countryCode`');
    });

    it("passes dataset filters through resolved fields before execution", async () => {
      const factory = createMockBuilderFactory([
        { countryCode: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { ordersWithAliases: OrdersWithAliases },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/ordersWithAliases/query",
          method: "POST",
          body: {
            dimensions: ["countryCode"],
            measures: ["revenue"],
            filters: [{ field: "createdAt", operator: "gte", value: "2025-01-01" }],
          },
        })
      );

      expect(response.status).toBe(200);
      expect(semanticBody(response).data).toEqual([
        { countryCode: "US", revenue: "5000" },
      ]);
      expect(factory._calls['where']).toContainEqual(["toDateTime64(orders.created_at, 9, 'UTC')", 'gte', '2025-01-01']);
    });

    it("applies dataset order/limit/offset via builder methods", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
            orderBy: [{ field: "revenue", direction: "desc" }],
            limit: 25,
            offset: 10,
          },
        })
      );

      expect(response.status).toBe(200);
      expect(factory._calls['orderBy']).toContainEqual(['`revenue`', 'DESC']);
      // Over-fetches one extra row (LIMIT 25 + 1) to derive pagination.hasMore.
      expect(factory._calls['limit']).toContainEqual([26]);
      expect(factory._calls['offset']).toContainEqual([10]);
    });

    it("caps dataset limit to the endpoint max limit", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: {
          orders: {
            dataset: Orders,
            maxLimit: 50,
          },
        },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
            limit: 500,
          },
        })
      );

      expect(response.status).toBe(200);
      // Limit is capped to maxLimit (50); the executor over-fetches one extra
      // row (51) for pagination, while returned data stays within the cap.
      expect(factory._calls['limit']).toContainEqual([51]);
    });

    it("accepts dataset limits and offsets above canonical agent defaults", async () => {
      const api = createAPI({
        datasets: { orders: { dataset: Orders, maxLimit: 20_000 } },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
            limit: 15_000,
            offset: 15_000,
          },
        })
      );

      expect(response.status).toBe(200);
    });

    it("includes dataset meta when X-Include-Meta header is set", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
          },
          headers: {
            'content-type': 'application/json',
            'x-include-meta': 'true',
          },
        })
      );

      expect(response.status).toBe(200);
      expect(semanticBody(response).meta).toBeDefined();
      expect(semanticBody(response).meta.sql).toBeUndefined();
      expect(semanticBody(response).meta.rowCount).toBe(1);
    });

    it("includes meta via the includeMeta input field (no header)", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
            includeMeta: true,
          },
        })
      );

      expect(response.status).toBe(200);
      expect(semanticBody(response).meta).toBeDefined();
      expect(semanticBody(response).meta.sql).toBeUndefined();
      expect(semanticBody(response).meta.rowCount).toBe(1);
    });

    it("returns pagination meta with hasMore when a limit is set", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
        { country: "DE", revenue: 3000 },
      ]);
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
            limit: 1,
          },
          headers: {
            'content-type': 'application/json',
            'x-include-meta': 'true',
          },
        })
      );

      expect(response.status).toBe(200);
      // Mock returns 2 rows for an over-fetched LIMIT 2 → trimmed to 1 + hasMore.
      expect(semanticBody(response).data).toHaveLength(1);
      expect(semanticBody(response).meta.pagination).toEqual({
        limit: 1,
        offset: 0,
        hasMore: true,
      });
    });

    it("runs per-endpoint middleware on a dataset endpoint", async () => {
      const calls: string[] = [];
      const api = createAPI({
        datasets: {
          orders: {
            dataset: Orders,
            middlewares: [
              async (_ctx, next) => {
                calls.push("before");
                const result = await next();
                calls.push("after");
                return result;
              },
            ],
          },
        },
        queryBuilder: createMockBuilderFactory([{ country: "US", revenue: 5000 }]),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { dimensions: ["country"], measures: ["revenue"] },
        })
      );

      expect(response.status).toBe(200);
      expect(calls).toEqual(["before", "after"]);
    });

    it("injects tenant filter into dataset queries when tenant config is provided", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { orders: TenantOrders },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
          column: 'tenant_id',
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
          },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(200);
      expect(factory._calls['where']).toContainEqual(['orders.tenant_id', 'eq', 'tenant-123']);
    });

    it("falls back to the dataset tenantKey for dataset tenant isolation without tenant.column", async () => {
      const factory = createMockBuilderFactory([
        { country: "US", revenue: 5000 },
      ]);
      const api = createAPI({
        datasets: { orders: TenantOrders },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: {
            dimensions: ["country"],
            measures: ["revenue"],
          },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(200);
      expect(factory._calls['where']).toContainEqual(['orders.tenant_id', 'eq', 'tenant-123']);
    });

    it("warns at startup using each entry's merged tenant settings", () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => { });
      try {
        createAPI({
          datasets: {
            // Entry-only tenancy on a dataset with no tenantKey.
            shared: { dataset: Orders, tenant: { extract: requiredTenantId } },
            // Global column differs, but the entry override matches tenantKey.
            scoped: { dataset: TenantOrders, tenant: { column: 'tenant_id' } },
          },
          queryBuilder: createMockBuilderFactory(),
          tenant: { extract: requiredTenantId, column: 'organization_id' },
        });
        const warnings = warnSpy.mock.calls.map(([message]) => String(message));
        expect(warnings).toContainEqual(expect.stringContaining('dataset "shared" (dataset "orders") has no tenantKey'));
        expect(warnings.some(message => message.includes('"scoped"'))).toBe(false);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("refuses a tenant-scoped dataset request when the dataset has no tenantKey", async () => {
      const factory = createMockBuilderFactory();
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: factory,
        auth: async ({ request }) => {
          const key = request.headers['x-api-key'];
          if (key === 'valid') return { tenantId: 'tenant-123' };
          return null;
        },
        tenant: {
          extract: requiredTenantId,
          required: true,
        },
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/orders/query",
          method: "POST",
          body: { dimensions: ["country"], measures: ["revenue"] },
          headers: {
            'content-type': 'application/json',
            'x-api-key': 'valid',
          },
        })
      );

      expect(response.status).toBe(500);
      expect(factory._calls['rawQuery'] ?? []).toHaveLength(0);
    });

    it("rejects empty dataset queries instead of falling back to raw table selection", async () => {
      const EmptyDataset = dataset("emptyDataset", {
        source: "orders",
        dimensions: {},
        measures: {},
      });
      const api = createAPI({
        datasets: { emptyDataset: EmptyDataset },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({
          path: "/datasets/emptyDataset/query",
          method: "POST",
          body: {},
        })
      );

      expect(response.status).toBe(400);
      expect(semanticBody(response).error.message)
        .toContain('must select at least one dimension or measure');
    });

    it("throws when a dataset route key collides with an existing query key", () => {
      expect(() =>
        createAPI({
          queries: {
            "dataset:orders": { query: async () => ({ ok: true }) },
          },
          datasets: { orders: Orders },
          queryBuilder: createMockBuilderFactory(),
        })
      ).toThrow('dataset "dataset:orders" collides with an existing query key');
    });

  });

  describe("semantic contract endpoint", () => {
    it("serves a stable, hashed contract for registered datasets", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({ path: "/contract", method: "GET" })
      );

      expect(response.status).toBe(200);
      const body = response.body as {
        version: number;
        contentHash: string;
        datasets: Record<string, { source: string; dimensions: Record<string, unknown> }>;
      };
      expect(body.version).toBe(4);
      expect(body.contentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(body.datasets.orders).not.toHaveProperty("source");
      expect(Object.keys(body.datasets.orders.dimensions)).toContain("country");
    });

    it("is not registered when no datasets are configured", async () => {
      const api = createAPI({
        queries: {},
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({ path: "/contract", method: "GET" })
      );

      expect(response.status).toBe(404);
    });

    it("matches the library serialization (endpoint does not mangle the contract)", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({ path: "/contract", method: "GET" })
      );
      const served = response.body as { contentHash: string };

      // Endpoint redacts SQL on the public surface, so compare with the same option.
      const expected = serializeSemanticContract(
        { orders: { ...Orders, datasets: { orders: Orders } } } as any,
        { includeSql: false },
      );

      expect(served.contentHash).toBe(expected.contentHash);
    });

    it("redacts raw SQL from the public contract endpoint", async () => {
      const SqlOrders = dataset("sqlOrders", {
        source: "orders",
        dimensions: { bucket: dimension.string({ sql: "upper(status)" }) },
        measures: { c: measure.count("bucket") },
      });
      const api = createAPI({
        datasets: { sqlOrders: SqlOrders },
        queryBuilder: createMockBuilderFactory(),
      });

      const response = await api.handler(
        createRequest({ path: "/contract", method: "GET" })
      );

      const body = response.body as {
        datasets: Record<string, { dimensions: Record<string, { sql?: string }> }>;
      };
      expect(response.status).toBe(200);
      expect(body.datasets.sqlOrders.dimensions.bucket).not.toHaveProperty("sql");
    });

    it("honors a custom semanticPaths.contract path", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        semanticPaths: { contract: "/semantic-contract" },
        queryBuilder: createMockBuilderFactory(),
      });

      const custom = await api.handler(
        createRequest({ path: "/semantic-contract", method: "GET" })
      );
      const defaulted = await api.handler(
        createRequest({ path: "/contract", method: "GET" })
      );

      expect(custom.status).toBe(200);
      expect(defaulted.status).toBe(404);
    });

    it("returns a stable hash across repeated requests (cached)", async () => {
      const api = createAPI({
        datasets: { orders: Orders },
        queryBuilder: createMockBuilderFactory(),
      });

      const first = await api.handler(createRequest({ path: "/contract", method: "GET" }));
      const second = await api.handler(createRequest({ path: "/contract", method: "GET" }));

      expect((first.body as { contentHash: string }).contentHash).toBe(
        (second.body as { contentHash: string }).contentHash,
      );
    });
  });
});

// =============================================================================
// SEMANTIC ENDPOINT RESULT CACHING
// =============================================================================

describe("semantic endpoint result caching", () => {
  /**
   * Counts actual executions (execute/rawQuery), not builder construction —
   * validation also builds queries via table(), so table() counts would
   * overstate executions.
   */
  function createExecutionCountingFactory() {
    const inner = createMockBuilderFactory();
    let executions = 0;

    const factory: QueryBuilderFactoryLike = {
      table: (name: string) => {
        const builder = inner.table(name);
        const originalExecute = builder.execute.bind(builder);
        builder.execute = (async () => {
          executions += 1;
          return originalExecute();
        }) as QueryBuilderLike['execute'];
        return builder;
      },
      rawQuery: async (sql: string, params?: unknown[]) => {
        executions += 1;
        return inner.rawQuery(sql, params);
      },
    };

    return { factory, getExecutions: () => executions };
  }

  it("caches when the query builder comes from a context function", async () => {
    const { factory, getExecutions } = createExecutionCountingFactory();
    const api = createAPI({
      context: () => ({ db: factory }),
      datasets: {
        orders: { dataset: Orders, cache: 60_000 },
      },
    });

    const request = () => api.handler(
      createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { measures: ["revenue"], dimensions: ["country"], includeMeta: true },
      })
    );

    expect((await request()).status).toBe(200);
    const second = await request();

    expect(getExecutions()).toBe(1);
    const secondMeta = semanticBody(second).meta as { cache?: { hit: boolean } } | undefined;
    expect(secondMeta?.cache).toMatchObject({ hit: true });
  });

  it("serves repeated dataset queries from the cache when the entry sets cache", async () => {
    const { factory, getExecutions } = createExecutionCountingFactory();
    const api = createAPI({
      datasets: {
        orders: { dataset: Orders, cache: 60_000 },
      },
      queryBuilder: factory,
    });

    const request = () => api.handler(
      createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"], includeMeta: true },
      })
    );

    const first = await request();
    const second = await request();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(getExecutions()).toBe(1);

    const secondMeta = semanticBody(second).meta as { cache?: { hit: boolean } } | undefined;
    expect(secondMeta?.cache).toMatchObject({ hit: true });
  });

  it("does not cache when the entry has no cache setting", async () => {
    const { factory, getExecutions } = createExecutionCountingFactory();
    const api = createAPI({
      datasets: { orders: Orders },
      queryBuilder: factory,
    });

    const request = () => api.handler(
      createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"] },
      })
    );

    await request();
    await request();

    expect(getExecutions()).toBe(2);
  });

  it("different query bodies never share cache entries", async () => {
    const { factory, getExecutions } = createExecutionCountingFactory();
    const api = createAPI({
      datasets: {
        orders: { dataset: Orders, cache: 60_000 },
      },
      queryBuilder: factory,
    });

    await api.handler(
      createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["country"], measures: ["revenue"] },
      })
    );
    await api.handler(
      createRequest({
        path: "/datasets/orders/query",
        method: "POST",
        body: { dimensions: ["status"], measures: ["revenue"] },
      })
    );

    expect(getExecutions()).toBe(2);
  });
});

describe("cacheObservability", () => {
  it("reports no layers for a queries-only API with a bare builder", async () => {
    const api = createAPI({
      queries: { ping: { query: async () => ({ ok: true }) } },
    });

    await expect(api.cacheObservability.getStats()).resolves.toEqual([]);
    await expect(api.cacheObservability.clear()).resolves.toEqual({ cleared: [] });
  });

  it("reports the semantic layer once semantic endpoints are registered", async () => {
    const api = createAPI({
      datasets: { orders: Orders },
      queryBuilder: createMockBuilderFactory(),
    });

    const layers = await api.cacheObservability.getStats();

    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ layer: "semantic", clearSupported: true });
    expect(layers[0].stats).toMatchObject({ hits: 0, misses: 0, staleHits: 0 });
  });

  it("detects a cache controller on the query builder and reports both layers", async () => {
    const builderCache = {
      getStats: () => ({ hits: 2, misses: 1, staleHits: 0, revalidations: 0, hitRate: 2 / 3 }),
      clear: vi.fn(async () => undefined),
    };
    const factory = Object.assign(createMockBuilderFactory(), { cache: builderCache });

    const api = createAPI({
      datasets: { orders: Orders },
      queryBuilder: factory,
    });

    const layers = await api.cacheObservability.getStats();

    expect(layers.map((l) => l.layer)).toEqual(["semantic", "builder"]);
    expect(layers[1].stats).toMatchObject({ revalidations: 0 });

    await expect(api.cacheObservability.clear("builder")).resolves.toEqual({
      cleared: ["builder"],
    });
    expect(builderCache.clear).toHaveBeenCalledOnce();
  });

  it("counts semantic lookups from cache-enabled endpoint executions", async () => {
    const api = createAPI({
      datasets: { orders: { dataset: Orders, cache: 60_000 } },
      queryBuilder: createMockBuilderFactory(),
    });

    await api.execute("dataset:orders", { input: { measures: ["revenue"] } });
    await api.execute("dataset:orders", { input: { measures: ["revenue"] } });

    const [semantic] = await api.cacheObservability.getStats();
    expect(semantic.stats).toMatchObject({ hits: 1, misses: 1 });

    await expect(api.cacheObservability.clear()).resolves.toEqual({ cleared: ["semantic"] });
    await api.execute("dataset:orders", { input: { measures: ["revenue"] } });
    const [after] = await api.cacheObservability.getStats();
    expect(after.stats).toMatchObject({ hits: 1, misses: 2 });
  });
});

describe('trusted semantic diagnostics', () => {
  it('redacts tenant IDs and SQL unless the server grants access', async () => {
    for (const trustedDiagnostics of [false, true]) {
      const api = createAPI({
        datasets: { sales: { dataset: TenantOrders, trustedDiagnostics } },
        queryBuilder: createMockBuilderFactory(),
        auth: async () => ({ tenantId: 'private-tenant-id' }),
        tenant: { extract: requiredTenantId, required: true },
      });
      const path = '/datasets/sales/query';
      for (const includeMeta of [true, false]) {
        const response = await api.handler(createRequest({
          path, body: includeMeta ? { includeMeta: true } : {},
          headers: { 'content-type': 'application/json', 'x-include-meta': includeMeta ? 'false' : 'true' },
        }));
        expect(response.status).toBe(200);
        const meta = semanticBody(response).meta;
        expect(meta.rowCount).toBe(2);
        if (trustedDiagnostics) {
          expect(meta.tenant).toBe('private-tenant-id');
          expect(meta.sql).toBeDefined();
        } else {
          expect(meta).not.toHaveProperty('sql');
          expect(meta).not.toHaveProperty('tenant');
          expect(JSON.stringify(meta)).not.toContain('private-tenant-id');
        }
      }
      const requestGrant = await api.handler(createRequest({ path, body: { includeMeta: true, trustedDiagnostics: true } }));
      expect(requestGrant.status).toBe(400);
    }
  });
});
