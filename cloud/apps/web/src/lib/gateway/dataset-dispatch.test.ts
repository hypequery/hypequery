import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchDatasetRequest } from "./dataset-dispatch";
import { FORWARDED_QUERY_FIELDS } from "./request-fields";
import type { ExecutionPool } from "../execution/executor-destination";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";

const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

const pool: ExecutionPool = Object.freeze({
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
});

const dataset = { name: "orders" } as never;
const projectId = "project-id";

function input(body: unknown, overrides: Record<string, unknown> = {}) {
  return {
    request: new Request("https://cloud.hypequery.com/api/analytics/datasets/orders/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    requestId: REQUEST_ID,
    traceparent: `00-${"b".repeat(32)}-${"c".repeat(16)}-01`,
    projectId,
    dataset,
    activationRevision: REVISION,
    datasetAccess: NOT_A_MEMBER,
    principal: { subject: "credential-id", roles: [], scopes: [] },
    tenantId: undefined,
    ...overrides,
  } as never;
}

function executorReturning(body: unknown, status = 200) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

const rows = {
  ok: true,
  result: {
    kind: "hypequery-semantic-invocation-result",
    version: 1,
    activationRevision: REVISION,
    data: [{ status: "paid", revenue: 100 }],
    meta: { rowCount: 1 },
  },
};

describe("dataset dispatch", () => {
  let doFetch: ReturnType<typeof executorReturning>;

  beforeEach(() => {
    doFetch = executorReturning(rows);
  });

  it.each(["tenant-required", "output-invalid", "configuration-invalid"] as const)(
    "preserves the precise %s outcome independently of HTTP status",
    async (category) => {
      const onOutcome = vi.fn();
      const response = await dispatchDatasetRequest(input({}, { onOutcome }), {
        pool,
        fetch: executorReturning({
          ok: false,
          failure: {
            kind: "hypequery-semantic-invocation-failure",
            version: 1,
            category,
            code: "HQ_SEMANTIC_TEST",
            message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
            retryable: false,
            relist: false,
          },
        }) as never,
      });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(onOutcome).toHaveBeenCalledWith({
        outcomeCategory: category,
        failureCode: "HQ_SEMANTIC_TEST",
        requestBody: { kind: "dataset", dataset: "orders" },
      });
    },
  );

  it("returns rows in Serve's shape", async () => {
    const onOutcome = vi.fn();
    const response = await dispatchDatasetRequest(input({ measures: ["revenue"] }, { onOutcome }), {
      pool,
      fetch: doFetch as never,
    });

    expect(onOutcome).toHaveBeenCalledWith({
      outcomeCategory: "success",
      responseRows: 1,
      requestBody: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: [{ status: "paid", revenue: 100 }],
      meta: { rowCount: 1 },
    });
    expect(response.headers.get("x-hypequery-activation-revision")).toBe(REVISION);
    const [, executorInit] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(new Headers(executorInit.headers).get("traceparent")).toBe(
      `00-${"b".repeat(32)}-${"c".repeat(16)}-01`,
    );
  });

  it("refuses an oversized public body before contacting the executor", async () => {
    const response = await dispatchDatasetRequest(input("x".repeat(129 * 1024)), {
      pool,
      fetch: doFetch as never,
    });

    expect(response.status).toBe(413);
    expect(doFetch).not.toHaveBeenCalled();
  });

  // The URL already decided which dataset this is, and authorization happened
  // against that answer. A body that disagrees must not get a second opinion.
  it("takes the dataset name from the endpoint, never from the body", async () => {
    const response = await dispatchDatasetRequest(
      input({ dataset: "orders", measures: ["revenue"] }),
      {
        pool,
        fetch: doFetch as never,
      },
    );

    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).operation.dataset).toBe("orders");
  });

  // Running the URL's dataset for a body that names another would answer a
  // different question with no error, as an ignored `kind` would.
  it("refuses a body naming another dataset than the endpoint's, by name", async () => {
    const onOutcome = vi.fn();
    const response = await dispatchDatasetRequest(
      input({ dataset: "customers", measures: ["revenue"] }, { onOutcome }),
      { pool, fetch: doFetch as never },
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        type: "VALIDATION_ERROR",
        message:
          "`dataset` isn't supported in dataset queries yet. This endpoint queries `orders`: omit the body's `dataset` or call that dataset's endpoint.",
        details: { code: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED", fields: ["dataset"] },
      },
    });
    expect(onOutcome).toHaveBeenCalledWith({
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED",
      failureDetail: { fields: ["dataset"] },
    });
    expect(doFetch).not.toHaveBeenCalled();
  });

  it.each([[null], [""]])("runs a body whose dataset (%j) names nothing", async (value) => {
    const response = await dispatchDatasetRequest(
      input({ dataset: value, measures: ["revenue"] }),
      {
        pool,
        fetch: doFetch as never,
      },
    );
    expect(response.status).toBe(200);
  });

  // Decision 0022: only the member path sets `customers`, and the envelope says so.
  it("sends every customer as a member's request, and nothing new otherwise", async () => {
    const sent = async (overrides: Record<string, unknown>, body: unknown = {}) => {
      doFetch.mockClear();
      await dispatchDatasetRequest(input(body, overrides), { pool, fetch: doFetch as never });
      const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
      return JSON.parse(init.body as string);
    };
    expect(await sent({ customers: "all" })).toMatchObject({ customers: "all", caller: "member" });
    // Other requests stay byte-identical for an executor that predates the fields.
    const plain = await sent({});
    expect(plain).not.toHaveProperty("customers");
    expect(plain).not.toHaveProperty("caller");
    // A body can't ask for it: the keys are refused by name, and nothing runs.
    doFetch.mockClear();
    const refused = await dispatchDatasetRequest(input({ customers: "all", caller: "member" }), {
      pool,
      fetch: doFetch as never,
    });
    expect(refused.status).toBe(400);
    await expect(refused.json()).resolves.toMatchObject({
      error: { details: { fields: ["customers", "caller"] } },
    });
    expect(doFetch).not.toHaveBeenCalled();
  });

  // Tenancy is resolved from a validated header by the route. A body field
  // named `tenantId` is just a field named `tenantId`.
  it("ignores a tenant in the request body", async () => {
    await dispatchDatasetRequest(
      input({ tenantId: "attacker-tenant" }, { tenantId: "customer-42" }),
      { pool, fetch: doFetch as never },
    );

    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    const sent = JSON.parse(init.body as string);
    expect(sent.tenantId).toBe("customer-42");
    // The project-only envelope: the authenticated project's ID, never a slug.
    expect(sent.version).toBe(2);
    expect(sent.target).toEqual({ projectId });
    expect(JSON.stringify(sent.operation)).not.toContain("attacker-tenant");
  });

  describe("embed constraints and field visibility", () => {
    const constrained = {
      name: "orders",
      filters: [{ name: "account_id", field: "account_id", operators: ["eq", "in"] }],
    } as never;
    const constraints = [{ filter: "account_id", operator: "eq", value: 42 }];
    const accountIs42 = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "account_id" },
      right: { kind: "literal", value: 42 },
    };
    const own = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "account_id" },
      right: { kind: "literal", value: 7 },
    };
    const visibility = {
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: { orders: { dimensions: ["status"], measures: ["revenue"] } },
    };

    async function sent(body: unknown, overrides: Record<string, unknown> = {}) {
      await dispatchDatasetRequest(
        input(body, { dataset: constrained, constraints, ...overrides }),
        { pool, fetch: doFetch as never },
      );
      expect(doFetch).toHaveBeenCalledTimes(1);
      const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
      return JSON.parse(init.body as string);
    }

    it("sends the constraints beside the caller's operation, never inside it", async () => {
      const envelope = await sent({ filters: [own] });
      expect(envelope.constraints).toEqual([accountIs42]);
      // The executor's data plane ANDs them on (RFC 0019); the gateway no
      // longer edits the caller's filters.
      expect(envelope.operation.filters).toEqual([own]);
    });

    it("sends an in constraint as a tagged array the envelope accepts", async () => {
      const envelope = await sent(
        {},
        { constraints: [{ filter: "account_id", operator: "in", value: [1, 2] }] },
      );
      expect(envelope.constraints).toEqual([
        {
          kind: "comparison",
          operator: "in",
          left: { kind: "reference", name: "account_id" },
          right: {
            kind: "literal",
            value: { $hypequery: { type: "array", version: 1, values: [1, 2] } },
          },
        },
      ]);
    });

    it("sends the permission set as Core's visibility record", async () => {
      const envelope = await sent({ measures: ["revenue"] }, { fieldVisibility: visibility });
      expect(envelope.fieldVisibility).toEqual(visibility);
    });

    it("sends neither for a caller without a permission set or constraints", async () => {
      const envelope = await sent({ measures: ["revenue"] }, { constraints: undefined });
      expect(envelope).not.toHaveProperty("constraints");
      expect(envelope).not.toHaveProperty("fieldVisibility");
    });

    it("leaves hidden fields, joins and unenforceable constraints to the executor", async () => {
      // The interim gateway checks are gone: one enforcement, in the data plane.
      const envelope = await sent(
        { dimensions: ["customer.email"] },
        { dataset: { name: "orders", filters: [] }, fieldVisibility: visibility },
      );
      expect(envelope.operation.dimensions).toEqual(["customer.email"]);
    });

    it("refuses a body whose filters aren't a list rather than sending it", async () => {
      const response = await dispatchDatasetRequest(
        input({ filters: { or: true } }, { dataset: constrained, constraints }),
        { pool, fetch: doFetch as never },
      );
      expect(response.status).toBe(400);
      expect(doFetch).not.toHaveBeenCalled();
    });

    it("keeps constraint values out of the logged request body", async () => {
      const onOutcome = vi.fn();
      await dispatchDatasetRequest(
        input({ measures: ["revenue"] }, { dataset: constrained, constraints, onOutcome }),
        { pool, fetch: doFetch as never },
      );
      expect(onOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          requestBody: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
        }),
      );
    });

    it("answers the data plane's unenforceable-constraint refusal as forbidden", async () => {
      const onOutcome = vi.fn();
      const response = await dispatchDatasetRequest(
        input({}, { dataset: constrained, constraints, onOutcome }),
        {
          pool,
          fetch: executorReturning({
            ok: false,
            failure: {
              kind: "hypequery-semantic-invocation-failure",
              version: 1,
              category: "forbidden",
              code: "HQ_SEMANTIC_CONSTRAINT_UNENFORCEABLE",
              message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES.forbidden,
              retryable: false,
              relist: false,
            },
          }) as never,
        },
      );
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain("account_id");
      expect(onOutcome).toHaveBeenCalledWith(
        expect.objectContaining({
          outcomeCategory: "forbidden",
          failureCode: "HQ_SEMANTIC_CONSTRAINT_UNENFORCEABLE",
        }),
      );
    });
  });

  it("records only the validated semantic query, never ignored public fields", async () => {
    const onOutcome = vi.fn();
    await dispatchDatasetRequest(
      input(
        { measures: ["revenue"], token: "must-not-be-logged", tenantId: "forged" },
        { onOutcome },
      ),
      { pool, fetch: doFetch as never },
    );

    expect(onOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        requestBody: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
      }),
    );
  });

  it("does not record a body when semantic validation fails", async () => {
    const onOutcome = vi.fn();
    const response = await dispatchDatasetRequest(
      input({ limit: "invalid", token: "must-not-be-logged" }, { onOutcome }),
      { pool, fetch: doFetch as never },
    );

    expect(response.status).toBe(400);
    expect(onOutcome).toHaveBeenCalledWith({
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_SEMANTIC_QUERY_INVALID",
    });
  });

  describe("generated clients", () => {
    const withSchema = (schema: string | null, liveSchemaHash: string | null | undefined) =>
      input(
        { measures: ["revenue"] },
        {
          request: new Request("https://cloud.hypequery.com/api/analytics/datasets/orders/query", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(schema === null ? {} : { "x-hypequery-client-schema": schema }),
            },
            body: JSON.stringify({ measures: ["revenue"] }),
          }),
          ...(liveSchemaHash === undefined ? {} : { liveSchemaHash }),
        },
      );

    it("refuses a client generated before the endpoint changed, naming the fix", async () => {
      const response = await dispatchDatasetRequest(withSchema("a".repeat(64), "b".repeat(64)), {
        pool,
        fetch: doFetch as never,
      });
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body).toMatchObject({
        error: { type: "VALIDATION_ERROR", details: { code: "CLIENT_SCHEMA_CHANGED" } },
      });
      expect(body.error.message).toContain("hypequery generate:client --cloud");
      expect(doFetch).not.toHaveBeenCalled();
    });

    it("refuses one pinned to an endpoint the release can no longer export", async () => {
      const response = await dispatchDatasetRequest(withSchema("a".repeat(64), null), {
        pool,
        fetch: doFetch as never,
      });
      expect(response.status).toBe(409);
    });

    it("runs a matching client, and never checks a request without the header", async () => {
      expect(
        (
          await dispatchDatasetRequest(withSchema("a".repeat(64), "a".repeat(64)), {
            pool,
            fetch: doFetch as never,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await dispatchDatasetRequest(withSchema(null, undefined), {
            pool,
            fetch: doFetch as never,
          })
        ).status,
      ).toBe(200);
    });
  });

  it("carries having and timezone to the executor instead of dropping them", async () => {
    const having = [{ measure: "revenue", operator: "gt", value: 1 }];
    const response = await dispatchDatasetRequest(
      input({ measures: ["revenue"], having, timezone: "Europe/Madrid" }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).operation).toMatchObject({
      measures: ["revenue"],
      having,
      timezone: "Europe/Madrid",
    });
  });

  it("sends Core's flat client filters as protocol comparisons", async () => {
    const response = await dispatchDatasetRequest(
      input({
        measures: ["revenue"],
        filters: [
          { field: "status", operator: "in", value: ["paid", "refunded"] },
          { field: "region", operator: "isNull" },
        ],
      }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).operation.filters).toEqual([
      {
        kind: "comparison",
        operator: "in",
        left: { kind: "reference", name: "status" },
        right: {
          kind: "literal",
          value: { $hypequery: { type: "array", version: 1, values: ["paid", "refunded"] } },
        },
      },
      { kind: "comparison", operator: "isNull", left: { kind: "reference", name: "region" } },
    ]);
  });

  it("sends filter groups and a filter calculation's flat where in protocol form", async () => {
    const response = await dispatchDatasetRequest(
      input({
        measures: ["revenue"],
        filters: [
          {
            or: [
              { field: "status", operator: "eq", value: "paid" },
              { field: "region", operator: "isNull" },
            ],
          },
        ],
        calculations: [
          {
            name: "paidRevenue",
            filter: {
              measure: "revenue",
              where: [{ field: "status", operator: "eq", value: "paid" }],
            },
          },
        ],
      }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    const { operation } = JSON.parse(init.body as string);
    const paid = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "status" },
      right: { kind: "literal", value: "paid" },
    };
    expect(operation.filters).toEqual([
      {
        kind: "logical",
        operator: "or",
        operands: [
          paid,
          { kind: "comparison", operator: "isNull", left: { kind: "reference", name: "region" } },
        ],
      },
    ]);
    expect(operation.calculations[0].filter.where).toEqual([paid]);
  });

  it("carries timeKey and fill to the executor instead of dropping them (RFC 0029)", async () => {
    const response = await dispatchDatasetRequest(
      input({ measures: ["revenue"], by: "day", timeKey: "shippedAt", fill: true }),
      { pool, fetch: doFetch as never },
    );
    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).operation).toMatchObject({
      measures: ["revenue"],
      by: "day",
      timeKey: "shippedAt",
      fill: true,
    });
  });

  it("forwards every query field Core's dataset query has, and only those", () => {
    expect([...FORWARDED_QUERY_FIELDS].sort()).toEqual(
      [
        "by",
        "calculations",
        "dimensions",
        "fill",
        "filters",
        "having",
        "includeMeta",
        "limit",
        "limitBy",
        "measures",
        "offset",
        "orderBy",
        "other",
        "segments",
        "timeKey",
        "timezone",
      ].sort(),
    );
  });

  it("forwards extension 2 fields on any release, for the data plane to check (RFC 0015, 0026)", async () => {
    const body = {
      dimensions: ["status"],
      measures: ["revenue"],
      orderBy: [{ field: "revenue", direction: "desc" }],
      by: "hour",
      segments: ["paid"],
      calculations: [{ name: "share", share: { measure: "revenue" } }],
      limitBy: { n: 3, by: ["status"] },
    };
    const response = await dispatchDatasetRequest(input(body), { pool, fetch: doFetch as never });
    expect(response.status).toBe(200);
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).operation).toEqual({
      kind: "dataset",
      dataset: "orders",
      ...body,
    });
  });

  describe("fields the app doesn't serve", () => {
    it.each([
      [{ measures: ["revenue"], kind: "metric" }, ["kind"]],
      [{ measures: ["revenue"], compare: { period: "previous" } }, ["compare"]],
      [{ measures: ["revenue"], grain: "day" }, ["grain"]],
      [
        { measures: ["revenue"], transforms: [{ op: "derive" }], futureField: true },
        ["transforms", "futureField"],
      ],
    ])("refuses %j by name instead of dropping it", async (body, fields) => {
      const onOutcome = vi.fn();
      const response = await dispatchDatasetRequest(input(body, { onOutcome }), {
        pool,
        fetch: doFetch as never,
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: { details: { code: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED", fields } },
      });
      expect(onOutcome).toHaveBeenCalledWith({
        outcomeCategory: "input-invalid",
        failureCode: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED",
        failureDetail: { fields },
      });
      expect(doFetch).not.toHaveBeenCalled();
    });

    it("runs a body whose kind is dataset, or whose unknown keys ask for nothing", async () => {
      for (const extra of [{ kind: "dataset" }, { kind: null }, { transforms: [], note: null }]) {
        const response = await dispatchDatasetRequest(input({ measures: ["revenue"], ...extra }), {
          pool,
          fetch: doFetch as never,
        });
        expect(response.status).toBe(200);
      }
    });

    it.each([['[{"measures":["revenue"],"segments":["paid"]}]'], ['"revenue"'], ["5"], ["null"]])(
      "refuses a body that isn't a JSON object (%s) instead of running the default query",
      async (body) => {
        const response = await dispatchDatasetRequest(input(body), {
          pool,
          fetch: doFetch as never,
        });
        expect(response.status).toBe(400);
        await expect(response.json()).resolves.toMatchObject({
          error: {
            message: "The request body must be a JSON object.",
            details: { code: "HQ_CLOUD_SEMANTIC_BODY_INVALID" },
          },
        });
        expect(doFetch).not.toHaveBeenCalled();
      },
    );

    it("forwards every field it serves, unchanged", async () => {
      const body = {
        dimensions: ["status"],
        measures: ["revenue"],
        filters: [],
        having: [{ measure: "revenue", operator: "gt", value: 1 }],
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 5,
        offset: 0,
        by: "month",
        timezone: "Europe/Madrid",
        includeMeta: true,
      };
      await dispatchDatasetRequest(input(body), { pool, fetch: doFetch as never });
      const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
      expect(JSON.parse(init.body as string).operation).toEqual({
        kind: "dataset",
        dataset: "orders",
        ...body,
      });
    });
  });

  describe("GET", () => {
    const get = (search: string, method = "GET", overrides: Record<string, unknown> = {}) =>
      input(undefined, {
        request: new Request(
          `https://cloud.hypequery.com/api/analytics/datasets/orders/query${search}`,
          { method },
        ),
        ...overrides,
      });

    // Serve's dataset route is POST only, and its manifest tells React so. A
    // query string the app ignored would run the default query: a different
    // answer with no error.
    it.each([
      // What `@hypequery/react` would send for GET: one param per field.
      ["?measures=revenue&dimensions=status", "GET"],
      ["?query=%7B%22measures%22%3A%5B%22revenue%22%5D%7D", "GET"],
      ["?unrelated", "GET"],
      ["?limit=5", "HEAD"],
    ])("refuses a query in the query string (%s, %s)", async (search, method) => {
      const onOutcome = vi.fn();
      const response = await dispatchDatasetRequest(get(search, method, { onOutcome }), {
        pool,
        fetch: doFetch as never,
      });

      expect(response.status).toBe(400);
      if (method === "GET")
        await expect(response.json()).resolves.toEqual({
          error: {
            type: "VALIDATION_ERROR",
            message:
              "Dataset queries aren't read from the query string. Send the query as a POST body.",
            details: { code: "HQ_CLOUD_SEMANTIC_BODY_INVALID" },
          },
        });
      expect(onOutcome).toHaveBeenCalledWith({
        outcomeCategory: "input-invalid",
        failureCode: "HQ_CLOUD_SEMANTIC_BODY_INVALID",
      });
      expect(doFetch).not.toHaveBeenCalled();
    });

    it("runs a bare GET as the default query, as an empty POST body does", async () => {
      const response = await dispatchDatasetRequest(get(""), { pool, fetch: doFetch as never });

      expect(response.status).toBe(200);
      const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
      expect(JSON.parse(init.body as string).operation).toEqual({
        kind: "dataset",
        dataset: "orders",
      });
    });
  });

  it("refuses a body that is not JSON before invoking anything", async () => {
    const response = await dispatchDatasetRequest(input("{"), { pool, fetch: doFetch as never });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { type: "VALIDATION_ERROR", details: { code: "HQ_CLOUD_SEMANTIC_BODY_INVALID" } },
    });
    expect(doFetch).not.toHaveBeenCalled();
  });

  it("maps each failure category onto a Serve status and type", async () => {
    const cases = [
      ["forbidden", 403, "FORBIDDEN"],
      ["tenant-required", 400, "VALIDATION_ERROR"],
      ["budget-exceeded", 413, "PAYLOAD_TOO_LARGE"],
      ["stale-activation", 409, "VALIDATION_ERROR"],
      ["executor-unavailable", 503, "SERVICE_UNAVAILABLE"],
      ["unsupported-capability", 501, "QUERY_FAILURE"],
    ] as const;

    for (const [category, status, type] of cases) {
      const failing = executorReturning(
        {
          ok: false,
          failure: {
            kind: "hypequery-semantic-invocation-failure",
            version: 1,
            category,
            // Underscored: the protocol rejects a hyphen in a failure code.
            code: `HQ_SEMANTIC_${category.toUpperCase().replace(/-/g, "_")}`,
            message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
            retryable: false,
            relist: false,
          },
        },
        400,
      );

      const response = await dispatchDatasetRequest(input({}), {
        pool,
        fetch: failing as never,
      });

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({
        error: { type, details: { category } },
      });
    }
  });

  // A worker outage must not read as a broken query, and must not take the
  // the app's UI with it — the route returns, the process stays up.
  it("reports an unreachable executor as a service outage", async () => {
    const unreachable = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    const response = await dispatchDatasetRequest(input({}), {
      pool,
      fetch: unreachable as never,
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    await expect(response.json()).resolves.toMatchObject({
      error: {
        type: "SERVICE_UNAVAILABLE",
        details: { retryable: true, code: "HQ_CLOUD_EXECUTOR_UNREACHABLE" },
      },
    });
  });

  // The executor's capacity refusal reaches a REST caller as a
  // retryable 503 with a hint, not as a broken query.
  it("forwards executor saturation as a retryable 503 with Retry-After", async () => {
    const saturated = executorReturning(
      {
        ok: false,
        failure: {
          kind: "hypequery-semantic-invocation-failure",
          version: 1,
          category: "executor-unavailable",
          code: "HQ_EXEC_SATURATED",
          message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["executor-unavailable"],
          retryable: true,
          relist: false,
        },
      },
      503,
    );

    const response = await dispatchDatasetRequest(input({}), {
      pool,
      fetch: saturated as never,
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    await expect(response.json()).resolves.toMatchObject({
      error: {
        type: "SERVICE_UNAVAILABLE",
        details: { category: "executor-unavailable", code: "HQ_EXEC_SATURATED", retryable: true },
      },
    });
  });

  it("does not invite a retry for a failure that is not retryable", async () => {
    const response = await dispatchDatasetRequest(input("{"), { pool, fetch: doFetch as never });

    expect(response.headers.get("retry-after")).toBeNull();
  });

  it("sends the pinned activation revision rather than letting the worker choose", async () => {
    await dispatchDatasetRequest(input({}), { pool, fetch: doFetch as never });

    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).activationRevision).toBe(REVISION);
  });
});
