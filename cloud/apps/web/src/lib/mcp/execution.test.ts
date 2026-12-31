import type { MCPToolExecutor } from "@hypequery/mcp";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gateway/all-customers-audit", () => ({ recordAllCustomersRead: vi.fn() }));
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";
import { queryFieldsFor, type QueryField } from "@/lib/contracts/served-capabilities";
import { createRemoteMcpExecutor, MCP_CHART_META_KEY, MCP_REQUEST_ID_META_KEY } from "./execution";
import { MeteringUnavailableError } from "@/lib/usage-metering/recorder";
import { recordAllCustomersRead } from "@/lib/gateway/all-customers-audit";

const discovery: MCPToolExecutor = {
  listTools: vi.fn(async () => ({ tools: [] })),
  callTool: vi.fn(async () => ({ content: [] })),
  listPrompts: vi.fn(async () => ({ prompts: [] })),
  getPrompt: vi.fn(async () => ({ messages: [] })),
  getManifestHash: () => "manifest",
};

/** Admits everything, so these tests exercise execution rather than the limiter. */
const unlimited = { acquire: async () => ({ allowed: true as const, release: () => undefined }) };

const context = {
  activationRevision: "a".repeat(64),
  principal: { subject: "credential", roles: ["analyst"], scopes: ["mcp:invoke"] },
  limiterIdentity: "credential:project-1:credential",
  projectId: "project-1",
  datasetAccess: NOT_A_MEMBER,
  limiter: unlimited,
};

function executorResponse(body: unknown) {
  return vi.fn(async (...args: Parameters<typeof fetch>) => {
    void args;
    return Response.json(body);
  });
}

describe("hosted MCP execution", () => {
  it("returns a retryable tool error when a successful execution cannot be metered", async () => {
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        createInvocation: () => ({
          requestId: "request-id",
          finish: async () => {
            throw new MeteringUnavailableError();
          },
        }),
      },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: executorResponse({
          ok: true,
          result: {
            kind: "hypequery-semantic-invocation-result",
            version: 1,
            activationRevision: context.activationRevision,
            data: [{ id: 1 }],
            meta: { rowCount: 1 },
          },
        }) as never,
      },
    );

    const result = await executor.callTool("query_dataset", { dataset: "orders" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: "MCP_EXECUTION_FAILED",
        retryable: true,
        message: expect.stringContaining("Retry after 1 second."),
      },
    });
    expect(JSON.stringify(result)).not.toContain('"id":1');
  });

  describe("soft plan limits", () => {
    const pool = {
      name: "default",
      url: new URL("https://executor.internal"),
      token: "executor-token-that-is-long-enough-to-pass",
    };
    const success = () =>
      executorResponse({
        ok: true,
        result: {
          kind: "hypequery-semantic-invocation-result",
          version: 1,
          activationRevision: context.activationRevision,
          data: [{ id: 1 }],
          meta: { rowCount: 1 },
        },
      });
    const usage = {
      plan: "starter" as const,
      month: "2026-11-01",
      executions: 1_000_003,
      includedExecutions: 1_000_000,
      overageExecutions: 3,
      executionCap: 10_000_000,
      warning: "overage" as const,
    };

    it("refuses at a paid plan's cap with the plan's code, not retryable", async () => {
      const { planLimitRefusal } = await import("@/lib/billing/plan-limits");
      const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
      const plan = planLimitRefusal("executionCap", "pro", PLAN_CATALOG.pro, new Date());
      const fetch = success();
      const finish = vi.fn(async (response: Response, outcome?: unknown) => {
        void response;
        void outcome;
        return null;
      });
      const executor = createRemoteMcpExecutor(
        discovery,
        {
          ...context,
          limiter: {
            acquire: async () => ({ allowed: false as const, retryAfterSeconds: 3_600, plan }),
          },
          createInvocation: () => ({ requestId: "request-id", finish }),
        },
        { pool, fetch: fetch as never },
      );

      const result = await executor.callTool("query_dataset", { dataset: "orders" });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            category: "budget",
            retryable: false,
            reason: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
            message: expect.stringContaining("100,000,000 executions a month"),
          },
        },
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(finish.mock.calls[0]![0].status).toBe(402);
      expect(finish.mock.calls[0]![1]).toEqual({
        outcomeCategory: "gateway-capacity",
        failureCode: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      });
    });

    it("serves past the allowance and reports the usage in `_meta`", async () => {
      const executor = createRemoteMcpExecutor(
        discovery,
        {
          ...context,
          limiter: unlimited,
          createInvocation: () => ({ requestId: "request-id", finish: async () => usage }),
        },
        { pool, fetch: success() as never },
      );

      const result = await executor.callTool("query_dataset", { dataset: "orders" });
      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ data: [{ id: 1 }] });
      expect(result._meta).toMatchObject({
        "com.hypequery/usage": {
          plan: "starter",
          month: "2026-11-01",
          executions: 1_000_003,
          includedExecutions: 1_000_000,
          overageExecutions: 3,
          executionCap: 10_000_000,
          warning: "overage",
        },
      });
    });

    it("never shows an end user the organisation's usage", async () => {
      const executor = createRemoteMcpExecutor(
        discovery,
        {
          ...context,
          endUser: { datasets: [], permission: {}, constraints: [] },
          limiter: unlimited,
          createInvocation: () => ({ requestId: "request-id", finish: async () => usage }),
        },
        { pool, fetch: success() as never },
      );

      const result = await executor.callTool("query_dataset", { dataset: "orders" });
      expect(result.isError).toBeUndefined();
      expect(result._meta).not.toHaveProperty("com.hypequery/usage");
    });
  });

  it("routes query_dataset through the remote executor with the pinned generation", async () => {
    const finish = vi.fn(async () => undefined);
    const createInvocation = vi.fn(() => ({ requestId: "request-id", finish }));
    const fetch = executorResponse({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: context.activationRevision,
        data: [{ status: "paid", revenue: "100" }],
        meta: { rowCount: 1 },
      },
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        tenantId: "customer-42",
        createInvocation,
      },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );

    const result = await executor.callTool("query_dataset", {
      dataset: "orders",
      dimensions: ["status"],
      measures: ["revenue"],
      grain: "month",
      tenantId: "forged-customer-43",
    });

    expect(result.structuredContent).toEqual({
      data: [{ status: "paid", revenue: "100" }],
      // Core's MCP result shape: no cache applied is `bypass`.
      meta: { rowCount: 1, cache: { status: "bypass" } },
    });
    const sent = JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string);
    const traceparent = new Headers((fetch.mock.calls[0]![1] as RequestInit).headers).get(
      "traceparent",
    );
    const traceId = traceparent?.split("-")[1];
    expect(sent).toMatchObject({
      version: 2,
      target: { projectId: context.projectId },
      activationRevision: context.activationRevision,
      principal: context.principal,
      tenantId: "customer-42",
      operation: {
        kind: "dataset",
        dataset: "orders",
        dimensions: ["status"],
        measures: ["revenue"],
        by: "month",
        includeMeta: true,
      },
    });
    expect(sent.operation.tenantId).toBeUndefined();
    expect(finish).toHaveBeenCalledWith(
      expect.any(Response),
      expect.objectContaining({
        outcomeCategory: "success",
        responseRows: 1,
        requestBody: sent.operation,
      }),
    );
    expect(createInvocation).toHaveBeenCalledWith({
      requestId: sent.requestId,
      traceId,
      datasetName: "orders",
      operation: "dataset-query",
    });
  });

  it("continues the MCP request's traceparent into the executor call", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const createInvocation = vi.fn(() => ({ requestId: "request-id", finish: async () => {} }));
    const fetch = executorResponse({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: context.activationRevision,
        data: [],
        meta: { rowCount: 0 },
      },
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        incomingTraceparent: `00-${traceId}-00f067aa0ba902b7-01`,
        createInvocation,
      },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );

    await executor.callTool("query_dataset", { dataset: "orders", measures: ["revenue"] });

    const sent = new Headers((fetch.mock.calls[0]![1] as RequestInit).headers);
    expect(sent.get("traceparent")).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    expect(sent.get("traceparent")).not.toContain("00f067aa0ba902b7");
    expect(createInvocation).toHaveBeenCalledWith(expect.objectContaining({ traceId }));
  });

  it.each([
    ["header", "x-hypequery-tenant-id"],
    ["consent", "Reconnect the MCP client"],
  ] as const)("says how to add a customer when a dataset needs one (%s)", async (remedy, hint) => {
    const fetch = executorResponse({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category: "tenant-required",
        code: "HQ_SEMANTIC_TENANT_REQUIRED",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["tenant-required"],
        retryable: false,
        relist: false,
      },
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, tenantRemedy: remedy },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );
    const result = await executor.callTool("query_dataset", { dataset: "orders" });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: "MCP_UNAUTHORIZED", category: "unauthorized" },
      },
    });
    expect(JSON.stringify(result)).toContain(hint);
  });

  it("returns closed MCP errors and keeps discovery calls local", async () => {
    const finish = vi.fn(async () => undefined);
    const createInvocation = vi.fn(() => ({
      requestId: "request-id",
      finish,
    }));
    const fetch = executorResponse({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category: "forbidden",
        code: "HQ_SEMANTIC_FORBIDDEN",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES.forbidden,
        retryable: false,
        relist: false,
      },
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, createInvocation },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );

    await expect(
      executor.callTool("query_dataset", { dataset: "orders", measures: ["revenue"] }),
    ).resolves.toMatchObject({
      isError: true,
      structuredContent: { error: { code: "MCP_UNAUTHORIZED", category: "unauthorized" } },
    });
    await executor.callTool("list_datasets", {});
    expect(discovery.callTool).toHaveBeenCalledWith("list_datasets", {}, undefined);
    // Discovery is logged but never reaches the executor.
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(createInvocation).toHaveBeenCalledTimes(2);
    expect(createInvocation).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: "dataset-list", datasetName: null }),
    );
    expect(finish).toHaveBeenCalledWith(
      expect.any(Response),
      expect.objectContaining({
        outcomeCategory: "forbidden",
        failureCode: "HQ_SEMANTIC_FORBIDDEN",
      }),
    );
  });

  it("never records arbitrary MCP arguments or invalid query input", async () => {
    const finish = vi.fn(async (...args: [Response, unknown?]) => {
      void args;
    });
    const createInvocation = vi.fn(() => ({ requestId: "request-id", finish }));
    const fetch = executorResponse({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: context.activationRevision,
        data: [],
        meta: { rowCount: 0 },
      },
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, createInvocation },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );

    await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      token: "must-not-be-logged",
    });
    expect(finish).toHaveBeenCalledWith(
      expect.any(Response),
      expect.objectContaining({
        requestBody: expect.objectContaining({
          kind: "dataset",
          dataset: "orders",
          measures: ["revenue"],
        }),
      }),
    );
    expect(JSON.stringify(finish.mock.calls[0]?.[1])).not.toContain("must-not-be-logged");

    finish.mockClear();
    await executor.callTool("query_dataset", {
      dataset: "orders",
      limit: "invalid",
      token: "must-not-be-logged",
    });
    expect(finish).toHaveBeenCalledWith(
      expect.any(Response),
      expect.not.objectContaining({ requestBody: expect.anything() }),
    );
  });
});

it("records an unconfigured executor as a closed MCP failure", async () => {
  vi.stubEnv("HYPEQUERY_EXECUTOR_URL", "");
  const finish = vi.fn(async () => undefined);
  try {
    const executor = createRemoteMcpExecutor(discovery, {
      ...context,
      createInvocation: () => ({ requestId: "request-id", finish }),
    });
    const result = await executor.callTool("query_dataset", { dataset: "orders" });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: { code: "MCP_EXECUTION_FAILED", category: "internal", retryable: false },
      },
    });
    expect(finish).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledWith(
      expect.any(Response),
      expect.objectContaining({
        outcomeCategory: "configuration-invalid",
        failureCode: "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED",
      }),
    );
    expect(JSON.stringify(result)).not.toContain("HYPEQUERY_EXECUTOR_URL");
  } finally {
    vi.unstubAllEnvs();
  }
});

// MCP `tools/call` spends the same gateway bucket as REST.
describe("hosted MCP gateway limits", () => {
  const pool = {
    name: "default",
    url: new URL("https://executor.internal"),
    token: "executor-token-that-is-long-enough-to-pass",
  };
  const rows = {
    ok: true,
    result: {
      kind: "hypequery-semantic-invocation-result",
      version: 1,
      activationRevision: context.activationRevision,
      data: [],
      meta: { rowCount: 0 },
    },
  };

  it("refuses a query over the limit as a retryable tool error without executing it", async () => {
    const fetch = executorResponse(rows);
    const finish = vi.fn(async (response: Response) => {
      void response;
    });
    const acquire = vi.fn(async () => ({ allowed: false as const, retryAfterSeconds: 7 }));
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        limiter: { acquire },
        createInvocation: () => ({ requestId: "request-id", finish }),
      },
      { pool, fetch: fetch as never },
    );

    const result = await executor.callTool("query_dataset", { dataset: "orders" });

    expect(acquire).toHaveBeenCalledWith({
      projectId: "project-1",
      identity: "credential:project-1:credential",
    });
    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          code: "MCP_RATE_LIMITED",
          category: "budget",
          retryable: true,
          retryAfterSeconds: 7,
          message: "Too many gateway requests. Try again shortly. Retry after 7 seconds.",
        },
      },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(finish.mock.calls[0]![0].status).toBe(429);
  });

  it("refuses a query past the plan's executions with the plan's code, not retryable", async () => {
    const { planLimitRefusal } = await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const plan = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, new Date());
    const fetch = executorResponse(rows);
    const finish = vi.fn(async (response: Response, outcome?: unknown) => {
      void response;
      void outcome;
    });
    const acquire = vi.fn(async () => ({ allowed: false as const, retryAfterSeconds: 0, plan }));
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        limiter: { acquire },
        createInvocation: () => ({ requestId: "request-id", finish }),
      },
      { pool, fetch: fetch as never },
    );

    const result = await executor.callTool("query_dataset", { dataset: "orders" });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        error: {
          category: "budget",
          retryable: false,
          reason: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
          message: plan.message,
        },
      },
    });
    expect(
      (result.structuredContent as { error: Record<string, unknown> }).error,
    ).not.toHaveProperty("retryAfterSeconds");
    expect(fetch).not.toHaveBeenCalled();
    expect(finish.mock.calls[0]![0].status).toBe(402);
    expect(finish.mock.calls[0]![1]).toEqual({
      outcomeCategory: "gateway-capacity",
      failureCode: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
    });
  });

  it("tells an end user nothing about the provider's plan, keeping its code for Logs", async () => {
    const { END_USER_PLAN_LIMIT_MESSAGE, planLimitRefusal } =
      await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const plan = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, new Date());
    const finish = vi.fn(async () => {});
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        endUser: { datasets: [], permission: {}, constraints: [] },
        limiter: { acquire: async () => ({ allowed: false as const, retryAfterSeconds: 0, plan }) },
        createInvocation: () => ({ requestId: "request-id", finish }),
      },
      { pool, fetch: executorResponse(rows) as never },
    );

    const result = await executor.callTool("query_dataset", { dataset: "orders" });

    const error = (result.structuredContent as { error: Record<string, unknown> }).error;
    expect(error).toMatchObject({
      reason: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      message: END_USER_PLAN_LIMIT_MESSAGE,
    });
    expect(JSON.stringify(result)).not.toMatch(/trial|cal\.com|upgrade/i);
  });

  it("spends the signed-in user's limits and names a per-user refusal", async () => {
    const fetch = executorResponse(rows);
    for (const [refusedBy, says] of [
      ["user-rate", "Too many queries for this user."],
      ["user-daily-quota", "This user has reached today's query limit. It resets at 00:00 UTC."],
    ] as const) {
      const acquire = vi.fn(async () => ({
        allowed: false as const,
        retryAfterSeconds: 3_600,
        refusedBy,
      }));
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, user: { userId: "user-1" }, limiter: { acquire } },
        { pool, fetch: fetch as never },
      );
      const result = await executor.callTool("query_dataset", { dataset: "orders" });
      expect(acquire).toHaveBeenCalledWith({
        projectId: "project-1",
        identity: "credential:project-1:credential",
        user: { userId: "user-1" },
      });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: "MCP_RATE_LIMITED",
            category: "budget",
            retryable: true,
            retryAfterSeconds: 3_600,
            message: expect.stringContaining(says),
          },
        },
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("spends the tenant's limits and names a per-tenant refusal", async () => {
    const fetch = executorResponse(rows);
    for (const [refusedBy, says] of [
      ["tenant-rate", "Too many queries for this customer."],
      [
        "tenant-daily-quota",
        "This customer has reached today's query limit. It resets at 00:00 UTC.",
      ],
    ] as const) {
      const acquire = vi.fn(async () => ({
        allowed: false as const,
        retryAfterSeconds: 3_600,
        refusedBy,
      }));
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, tenantId: "northwind", limiter: { acquire } },
        { pool, fetch: fetch as never },
      );
      const result = await executor.callTool("query_dataset", { dataset: "orders" });
      expect(acquire).toHaveBeenCalledWith({
        projectId: "project-1",
        identity: "credential:project-1:credential",
        tenantKey: "northwind",
      });
      expect(result).toMatchObject({
        isError: true,
        structuredContent: {
          error: {
            code: "MCP_RATE_LIMITED",
            category: "budget",
            retryable: true,
            retryAfterSeconds: 3_600,
            message: expect.stringContaining(says),
          },
        },
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("releases its permit whether the query succeeds or the executor fails", async () => {
    const release = vi.fn();
    const limiter = { acquire: vi.fn(async () => ({ allowed: true as const, release })) };
    const succeeding = createRemoteMcpExecutor(
      discovery,
      { ...context, limiter },
      { pool, fetch: executorResponse(rows) as never },
    );
    const failing = createRemoteMcpExecutor(
      discovery,
      { ...context, limiter },
      {
        pool,
        fetch: vi.fn(async () => {
          throw new TypeError("fetch failed");
        }) as never,
      },
    );

    await succeeding.callTool("query_dataset", { dataset: "orders" });
    await failing.callTool("query_dataset", { dataset: "orders" });

    expect(limiter.acquire).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("settles by REST's rule: the app's outages refund, the caller's own failures don't", async () => {
    const failure = (
      category: keyof typeof PROTOCOL_SEMANTIC_FAILURE_MESSAGES,
      code: string,
      retryable = false,
    ) => ({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category,
        code,
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
        retryable,
        relist: false,
      },
    });
    const cases = [
      // Unreachable: the client answers with a closed failure rather than throwing.
      [vi.fn(async () => Promise.reject(new TypeError("fetch failed"))), true, 503],
      [executorResponse(failure("executor-unavailable", "HQ_EXEC_SATURATED", true)), true, 503],
      [executorResponse(failure("cancelled", "HQ_SEMANTIC_CANCELLED")), false, 504],
      [executorResponse(failure("input-invalid", "HQ_SEMANTIC_INPUT_INVALID")), false, 400],
      [executorResponse(rows), false, 200],
    ] as const;
    for (const [fetch, refundQuota, status] of cases) {
      const release = vi.fn();
      const finish = vi.fn(async (response: Response) => void response);
      const executor = createRemoteMcpExecutor(
        discovery,
        {
          ...context,
          limiter: { acquire: async () => ({ allowed: true as const, release }) },
          createInvocation: () => ({ requestId: "request-id", finish }),
        },
        { pool, fetch: fetch as never },
      );
      await executor.callTool("query_dataset", { dataset: "orders" });
      expect([finish.mock.calls[0]![0].status, release.mock.calls[0]]).toEqual([
        status,
        [{ refundQuota }],
      ]);
    }
  });

  it("gives the quota back when the result can't be metered", async () => {
    const release = vi.fn();
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        limiter: { acquire: async () => ({ allowed: true as const, release }) },
        createInvocation: () => ({
          requestId: "request-id",
          finish: async () => {
            throw new MeteringUnavailableError();
          },
        }),
      },
      { pool, fetch: executorResponse(rows) as never },
    );
    await executor.callTool("query_dataset", { dataset: "orders" });
    expect(release).toHaveBeenCalledWith({ refundQuota: true });
  });

  it("gives the quota back when request logging throws unexpectedly, as REST does", async () => {
    const release = vi.fn();
    const finish = vi
      .fn(async (response: Response, outcome?: unknown) => {
        void response;
        void outcome;
      })
      .mockRejectedValueOnce(new Error("unexpected"));
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        limiter: { acquire: async () => ({ allowed: true as const, release }) },
        createInvocation: () => ({ requestId: "request-id", finish }),
      },
      { pool, fetch: executorResponse(rows) as never },
    );
    await expect(executor.callTool("query_dataset", { dataset: "orders" })).rejects.toThrow(
      "unexpected",
    );
    // The agent never received the result: the app's own failure.
    expect(release).toHaveBeenCalledWith({ refundQuota: true });
    expect(finish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 500 }), {
      outcomeCategory: "unexpected-internal-failure",
      failureCode: "HQ_CLOUD_GATEWAY_INTERNAL_FAILURE",
    });
  });

  it("stops waiting for a slot once the caller has gone away, as REST does", async () => {
    const acquire = vi.fn(async () => ({
      allowed: false as const,
      retryAfterSeconds: 1,
      busy: true as const,
    }));
    const controller = new AbortController();
    controller.abort();
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, limiter: { acquire } },
      { pool, fetch: executorResponse(rows) as never },
    );
    await executor.callTool("query_dataset", { dataset: "orders" }, controller.signal);
    expect(acquire).toHaveBeenCalledOnce();
  });

  it("ends the request's record when admission throws, so none is left open", async () => {
    const finish = vi.fn(async (response: Response, outcome?: unknown) => {
      void response;
      void outcome;
    });
    const executor = createRemoteMcpExecutor(discovery, {
      ...context,
      limiter: {
        acquire: async () => {
          throw new TypeError("limiter bug");
        },
      },
      createInvocation: () => ({ requestId: "request-id", finish }),
    });
    await expect(executor.callTool("query_dataset", { dataset: "orders" })).rejects.toThrow(
      "limiter bug",
    );
    expect(finish).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0]![0].status).toBe(500);
    expect(finish.mock.calls[0]![1]).toEqual({
      outcomeCategory: "unexpected-internal-failure",
      failureCode: "HQ_CLOUD_GATEWAY_INTERNAL_FAILURE",
    });
  });

  it("does not spend the budget on discovery", async () => {
    const limiter = { acquire: vi.fn() };
    const executor = createRemoteMcpExecutor(discovery, { ...context, limiter: limiter as never });

    await executor.listTools();
    await executor.callTool("list_datasets", {});

    expect(limiter.acquire).not.toHaveBeenCalled();
  });

  it("sends an end user's permission set and constraints to the executor in the envelope", async () => {
    const fetch = executorResponse({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: context.activationRevision,
        data: [{ revenue: "100" }],
        meta: { rowCount: 1 },
      },
    });
    const finish = vi.fn(async () => undefined);
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        tenantId: "northwind",
        createInvocation: () => ({ requestId: "request-id", finish }),
        endUser: {
          datasets: [
            {
              name: "orders",
              tenant: { kind: "not-required" },
              dimensions: [
                {
                  name: "status",
                  type: "string",
                  source: { kind: "column", column: "status" },
                  filterable: true,
                  groupable: true,
                },
                {
                  name: "region",
                  type: "string",
                  source: { kind: "column", column: "region" },
                  filterable: true,
                  groupable: true,
                },
              ],
              measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
              filters: [{ name: "region", field: "region", operators: ["eq"] }],
              relationships: [],
            },
          ] as never,
          permission: { orders: { dimensions: ["region"], measures: "*" } },
          constraints: [{ filter: "region", operator: "eq", value: "eu" }],
        },
      },
      {
        pool: {
          name: "default",
          url: new URL("https://executor.internal"),
          token: "executor-token-that-is-long-enough-to-pass",
        },
        fetch: fetch as never,
      },
    );

    // No gateway pre-check: a hidden field reaches the executor, whose data
    // plane refuses it like an unknown one, exactly as REST.
    await executor.callTool("query_dataset", { dataset: "orders", dimensions: ["status"] });
    expect(fetch).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    const envelope = sent.request ?? sent;
    expect(envelope).toMatchObject({
      tenantId: "northwind",
      fieldVisibility: {
        kind: "hypequery-field-visibility",
        version: 1,
        datasets: { orders: { dimensions: ["region"], measures: "*" } },
      },
      constraints: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name: "region" },
          right: { kind: "literal", value: "eu" },
        },
      ],
    });
    // The constraints travel beside the caller's query, never inside it.
    expect(envelope.operation).not.toHaveProperty("filters");

    // A dataset outside the release is sent with an empty record: still hidden.
    await executor.callTool("query_dataset", { dataset: "payroll", measures: ["cost"] });
    const second = JSON.parse(
      String((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    expect((second.request ?? second).fieldVisibility.datasets).toEqual({});
  });

  it("carries having and timezone to the executor", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, {
      pool,
      fetch: fetch as never,
    });
    const having = [{ measure: "revenue", operator: "gt", value: 1 }];
    await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      having,
      timezone: "Europe/Madrid",
    });
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation).toMatchObject({
      measures: ["revenue"],
      having,
      timezone: "Europe/Madrid",
    });
  });
  it("runs query_dataset's flat filters as protocol comparisons", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    const result = await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      filters: [
        { field: "status", operator: "eq", value: "paid" },
        { field: "amount", operator: "between", value: [1, 5] },
      ],
    });
    expect(result.isError).toBeFalsy();
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation.filters).toEqual([
      {
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "status" },
        right: { kind: "literal", value: "paid" },
      },
      {
        kind: "comparison",
        operator: "between",
        left: { kind: "reference", name: "amount" },
        right: {
          kind: "literal",
          value: { $hypequery: { type: "tuple", version: 1, values: [1, 5] } },
        },
      },
    ]);
  });

  it("forwards every query field the served table says MCP serves", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    // Each served field as `query_dataset` names it (`by` is its `grain`).
    const argument: Partial<Record<QueryField, [string, unknown]>> = {
      dimensions: ["dimensions", ["status"]],
      measures: ["measures", ["revenue"]],
      filters: ["filters", [{ field: "status", operator: "eq", value: "paid" }]],
      having: ["having", [{ measure: "revenue", operator: "gt", value: 1 }]],
      orderBy: ["orderBy", [{ field: "revenue", direction: "desc" }]],
      limit: ["limit", 10],
      offset: ["offset", 5],
      by: ["grain", "month"],
      timezone: ["timezone", "Europe/Madrid"],
      segments: ["segments", ["paid"]],
    };
    // Always set by the app, never the caller's.
    const fixed = new Set<QueryField>(["includeMeta"]);
    const served = queryFieldsFor("mcp", "serve").filter((field) => !fixed.has(field));
    expect(served.filter((field) => !argument[field])).toEqual([]);
    await executor.callTool("query_dataset", {
      dataset: "orders",
      ...Object.fromEntries(served.map((field) => argument[field]!)),
    });
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    const operation = (sent.request ?? sent).operation;
    for (const field of served) expect(operation).toHaveProperty(field);
  });

  it("carries segments to the executor (RFC 0015)", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      segments: ["paid"],
    });
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation).toMatchObject({ segments: ["paid"] });
  });

  it("refuses unmapped and unknown arguments by name instead of dropping them", async () => {
    const fetch = executorResponse(rows);
    const finish = vi.fn(async (...args: [Response, unknown?]) => {
      void args;
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, createInvocation: () => ({ requestId: "request-id", finish }) },
      { pool, fetch: fetch as never },
    );
    const result = await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      calculations: [{ name: "share", share: { measure: "revenue" } }],
      by: "day",
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED");
    expect(JSON.stringify(result)).toContain("`calculations`, `by`");
    expect(fetch).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(expect.any(Response), {
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED",
    });

    // An empty list asks for nothing, so it runs.
    await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      calculations: [],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses timeKey and fill by name: query_dataset doesn't map them (RFC 0029)", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    const result = await executor.callTool("query_dataset", {
      dataset: "orders",
      measures: ["revenue"],
      timeKey: "shippedAt",
      fill: true,
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("`timeKey`, `fill`");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sorts a grain query asked to order by its time dimension by the time bucket", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        datasetFacts: (dataset) =>
          dataset === "events" ? { timeKey: "event_time", defaultLimit: 100 } : undefined,
      },
      { pool, fetch: fetch as never },
    );
    const result = await executor.callTool("query_dataset", {
      dataset: "events",
      measures: ["active_users"],
      grain: "week",
      orderBy: [{ field: "event_time", direction: "asc" }],
    });
    expect(result.isError).toBeFalsy();
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation.orderBy).toEqual([
      { field: "period", direction: "asc" },
    ]);
  });

  it("keeps an order on the time dimension when the query groups by it", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, datasetFacts: () => ({ timeKey: "event_time", defaultLimit: 100 }) },
      { pool, fetch: fetch as never },
    );
    await executor.callTool("query_dataset", {
      dataset: "events",
      dimensions: ["event_time"],
      measures: ["active_users"],
      grain: "week",
      orderBy: [{ field: "event_time", direction: "desc" }],
    });
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation.orderBy).toEqual([
      { field: "event_time", direction: "desc" },
    ]);
  });

  it("refuses an order on a field the query doesn't select, by name, without executing", async () => {
    const fetch = executorResponse(rows);
    const finish = vi.fn(async (...args: [Response, unknown?]) => {
      void args;
    });
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, createInvocation: () => ({ requestId: "request-id", finish }) },
      { pool, fetch: fetch as never },
    );
    const result = await executor.callTool("query_dataset", {
      dataset: "events",
      dimensions: ["device_type"],
      measures: ["event_count"],
      orderBy: [{ field: "country", direction: "asc" }],
    });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("MCP_INVALID_ARGUMENTS");
    expect(text).toContain("orderBy[0].field `country`");
    expect(text).toContain("`device_type`, `event_count`");
    expect(result.structuredContent).toMatchObject({ error: { correctable: true } });
    expect(fetch).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(expect.any(Response), {
      outcomeCategory: "input-invalid",
      failureCode: "HQ_CLOUD_ORDER_BY_UNSELECTED",
    });
  });

  // Without measures Core selects every base measure, so ordering by one runs.
  it("sends an order on a measure when the query leaves measures to Core's default", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(
      discovery,
      { ...context, datasetFacts: () => ({ timeKey: "event_time", defaultLimit: 100 }) },
      { pool, fetch: fetch as never },
    );
    const result = await executor.callTool("query_dataset", {
      dataset: "events",
      dimensions: ["device_type"],
      grain: "week",
      orderBy: [
        { field: "event_count", direction: "desc" },
        { field: "event_time", direction: "asc" },
      ],
    });
    expect(result.isError).toBeFalsy();
    const sent = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect((sent.request ?? sent).operation.orderBy).toEqual([
      { field: "event_count", direction: "desc" },
      { field: "period", direction: "asc" },
    ]);
  });

  it("names the argument the envelope refuses, and the operators for an unknown one", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    const operator = await executor.callTool("query_dataset", {
      dataset: "events",
      measures: ["active_users"],
      filters: [
        { field: "country", operator: "eq", value: "ES" },
        { field: "user.is_internal", operator: "equals", value: false },
      ],
    });
    expect(operator.isError).toBe(true);
    const operatorText = (operator.content[0] as { text: string }).text;
    expect(operatorText).toContain("`filters[1].operator` isn't a filter operator");
    expect(operatorText).toContain("`eq`, `neq`, `gt`");

    const direction = await executor.callTool("query_dataset", {
      dataset: "events",
      measures: ["active_users"],
      orderBy: [{ field: "active_users", direction: "descending" }],
    });
    expect((direction.content[0] as { text: string }).text).toContain("`orderBy[0].direction`");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("limits a query that names no limit to Core's default, or the dataset's lower cap", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(
      discovery,
      {
        ...context,
        datasetFacts: (dataset) => ({ defaultLimit: dataset === "small" ? 25 : 100 }),
      },
      { pool, fetch: fetch as never },
    );
    const sentLimit = async (args: Record<string, unknown>) => {
      await executor.callTool("query_dataset", { measures: ["revenue"], ...args });
      const call = fetch.mock.calls.at(-1) as unknown as [string, RequestInit];
      const sent = JSON.parse(String(call[1].body));
      return (sent.request ?? sent).operation.limit;
    };
    expect(await sentLimit({ dataset: "orders" })).toBe(100);
    expect(await sentLimit({ dataset: "small" })).toBe(25);
    expect(await sentLimit({ dataset: "orders", limit: 500 })).toBe(500);
  });

  it("gives the checks that cover a refusal Core doesn't explain", async () => {
    const fetch = executorResponse({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category: "input-invalid",
        code: "HQ_SEMANTIC_INPUT_INVALID",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"],
        retryable: false,
        relist: false,
      },
    });
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    const result = await executor.callTool("query_dataset", {
      dataset: "events",
      measures: ["account.account_count"],
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain("MCP_INVALID_ARGUMENTS");
    expect(text).toContain("get_dataset_schema lists");
    expect(text).not.toContain(PROTOCOL_SEMANTIC_FAILURE_MESSAGES["input-invalid"]);
  });

  it("names the request in an error's text and structured error, not only in _meta", async () => {
    const fetch = executorResponse(rows);
    const executor = createRemoteMcpExecutor(discovery, context, { pool, fetch: fetch as never });
    const result = await executor.callTool("query_dataset", {
      dataset: "events",
      measures: ["active_users"],
      filters: [{ field: "country", operator: "equals", value: "ES" }],
    });
    const requestId = result._meta?.[MCP_REQUEST_ID_META_KEY] as string;
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect((result.content[0] as { text: string }).text).toContain(`(requestId: ${requestId})`);
    expect(result.structuredContent).toMatchObject({ error: { requestId } });
  });
});

describe("hosted MCP discovery history", () => {
  function recording() {
    const finish = vi.fn(async (...args: [Response, unknown?]) => {
      void args;
    });
    const createInvocation = vi.fn(
      (input: {
        requestId: string;
        traceId: string;
        datasetName: string | null;
        operation: string;
      }) => {
        void input;
        return { requestId: "request-id", finish };
      },
    );
    return { finish, createInvocation };
  }

  it("logs get_dataset_schema with its dataset and never calls the executor", async () => {
    const { finish, createInvocation } = recording();
    const fetch = vi.fn();
    const local: MCPToolExecutor = {
      ...discovery,
      callTool: vi.fn(async () => ({ content: [{ type: "text" as const, text: "{}" }] })),
    };
    const executor = createRemoteMcpExecutor(
      local,
      { ...context, createInvocation },
      { fetch: fetch as never },
    );

    await executor.callTool("get_dataset_schema", { dataset: "orders" });

    expect(fetch).not.toHaveBeenCalled();
    expect(createInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "dataset-schema", datasetName: "orders" }),
    );
    expect(finish).toHaveBeenCalledWith(expect.any(Response), { outcomeCategory: "success" });
  });

  it("logs a discovery error with Core's code", async () => {
    const { finish, createInvocation } = recording();
    const local: MCPToolExecutor = {
      ...discovery,
      callTool: vi.fn(async () => ({
        isError: true,
        content: [{ type: "text" as const, text: "Error" }],
        structuredContent: { error: { code: "MCP_NOT_FOUND" } },
      })),
    };
    const executor = createRemoteMcpExecutor(local, { ...context, createInvocation });

    const result = await executor.callTool("get_dataset_schema", { dataset: "missing" });

    expect(result.isError).toBe(true);
    const [response, outcome] = finish.mock.calls[0]!;
    expect(response.status).toBe(404);
    expect(outcome).toEqual({ outcomeCategory: "not-found", failureCode: "MCP_NOT_FOUND" });
  });

  it("leaves other tool names unlogged", async () => {
    const { createInvocation } = recording();
    const executor = createRemoteMcpExecutor(discovery, { ...context, createInvocation });
    await executor.callTool("query_metric", {});
    await executor.callTool("toString", {});
    expect(createInvocation).not.toHaveBeenCalled();
  });
  describe("request ID on every result", () => {
    const pool = {
      name: "default",
      url: new URL("https://executor.internal"),
      token: "executor-token-that-is-long-enough-to-pass",
    };

    function recorded() {
      const ids: string[] = [];
      const createInvocation = vi.fn(({ requestId }: { requestId: string }) => {
        ids.push(requestId);
        return { requestId, finish: async () => undefined };
      });
      return { ids, createInvocation };
    }

    it("names the logged request in an answer's _meta, leaving what the model reads unchanged", async () => {
      const { ids, createInvocation } = recorded();
      const fetch = executorResponse({
        ok: true,
        result: {
          kind: "hypequery-semantic-invocation-result",
          version: 1,
          activationRevision: context.activationRevision,
          data: [{ late: 37 }],
          meta: { rowCount: 1 },
        },
      });
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, createInvocation },
        { pool, fetch: fetch as never },
      );

      const result = await executor.callTool("query_dataset", { dataset: "shipments" });

      const sent = JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string);
      expect(ids).toEqual([sent.requestId]);
      expect(result._meta).toEqual({
        [MCP_CHART_META_KEY]: { type: "table" },
        [MCP_REQUEST_ID_META_KEY]: sent.requestId,
      });
      expect(result.structuredContent).toEqual({
        data: [{ late: 37 }],
        meta: { rowCount: 1, cache: { status: "bypass" } },
      });
      expect(JSON.stringify(result.content)).not.toContain(sent.requestId);
    });

    it("names it on a refused query and on discovery too", async () => {
      const { ids, createInvocation } = recorded();
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, createInvocation },
        { pool, fetch: executorResponse({}) as never },
      );

      const refused = await executor.callTool("query_dataset", {
        dataset: "orders",
        having: [{ field: "revenue" }],
      });
      const listed = await executor.callTool("list_datasets", {});

      expect(refused.isError).toBe(true);
      expect(refused._meta).toEqual({ [MCP_REQUEST_ID_META_KEY]: ids[0] });
      expect(listed._meta).toEqual({ [MCP_REQUEST_ID_META_KEY]: ids[1] });
      expect(new Set(ids).size).toBe(2);
    });

    it("keeps a discovery result's own _meta beside it", async () => {
      const { ids, createInvocation } = recorded();
      const executor = createRemoteMcpExecutor(
        {
          ...discovery,
          callTool: async () => ({ content: [], _meta: { "com.hypequery/toolMode": "catalog" } }),
        },
        { ...context, createInvocation },
      );

      const result = await executor.callTool("get_dataset_schema", { dataset: "orders" });

      expect(result._meta).toEqual({
        "com.hypequery/toolMode": "catalog",
        [MCP_REQUEST_ID_META_KEY]: ids[0],
      });
    });
  });

  describe("chart hint", () => {
    const pool = {
      name: "default",
      url: new URL("https://executor.internal"),
      token: "executor-token-that-is-long-enough-to-pass",
    };
    const rows = [
      { period: "2026-10-01", revenue: 120 },
      { period: "2026-11-01", revenue: 140 },
    ];
    const answered = (data: unknown[] = rows) =>
      executorResponse({
        ok: true,
        result: {
          kind: "hypequery-semantic-invocation-result",
          version: 1,
          activationRevision: context.activationRevision,
          data,
          meta: { rowCount: data.length },
        },
      });
    const shape = {
      timeDimensions: new Set(["created_at"]),
      formats: { revenue: { kind: "currency" as const, currency: "EUR" } },
      labels: { revenue: "Revenue", region: "Region" },
      additive: new Set(["revenue"]),
    };

    it("names the chart the chat would draw, leaving what the model reads unchanged", async () => {
      const shapeOf = vi.fn(() => shape);
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, shapeOf },
        { pool, fetch: answered() as never },
      );

      const result = await executor.callTool("query_dataset", {
        dataset: "orders",
        measures: ["revenue"],
        grain: "month",
      });

      expect(shapeOf).toHaveBeenCalledWith("orders");
      expect(result._meta?.[MCP_CHART_META_KEY]).toMatchObject({
        type: "line",
        x: "period",
        y: ["revenue"],
        format: { kind: "currency", currency: "EUR" },
        labels: { revenue: "Revenue" },
      });
      const value = { data: rows, meta: { rowCount: 2, cache: { status: "bypass" } } };
      expect(result.structuredContent).toEqual(value);
      expect(result.content).toEqual([{ type: "text", text: JSON.stringify(value) }]);
    });

    it("follows the shape rules: a number with no dimension, bars by one category", async () => {
      const executor = createRemoteMcpExecutor(discovery, context, {
        pool,
        fetch: answered([{ revenue: 1 }]) as never,
      });

      const kpi = await executor.callTool("query_dataset", {
        dataset: "orders",
        measures: ["revenue"],
      });
      const bars = await executor.callTool("query_dataset", {
        dataset: "orders",
        measures: ["revenue"],
        dimensions: ["region"],
      });

      expect(kpi._meta?.[MCP_CHART_META_KEY]).toEqual({ type: "kpi", y: ["revenue"] });
      expect(bars._meta?.[MCP_CHART_META_KEY]).toMatchObject({
        type: "bar",
        x: "region",
        y: ["revenue"],
      });
    });

    it("keeps the chart beside a member's plan usage", async () => {
      const usage = {
        plan: "starter" as const,
        month: "2026-11-01",
        executions: 1_000_003,
        includedExecutions: 1_000_000,
        overageExecutions: 3,
        executionCap: 10_000_000,
        warning: "overage" as const,
      };
      const executor = createRemoteMcpExecutor(
        discovery,
        {
          ...context,
          createInvocation: () => ({ requestId: "request-id", finish: async () => usage }),
        },
        { pool, fetch: answered() as never },
      );

      const result = await executor.callTool("query_dataset", {
        dataset: "orders",
        measures: ["revenue"],
        grain: "month",
      });

      expect(result._meta).toHaveProperty("com.hypequery/usage");
      expect(result._meta).toHaveProperty([MCP_CHART_META_KEY, "type"], "line");
    });

    it("gives no chart with an error", async () => {
      const executor = createRemoteMcpExecutor(discovery, context, {
        pool,
        fetch: executorResponse({
          ok: false,
          failure: {
            category: "input-invalid",
            code: "HQ_SEMANTIC_INPUT_INVALID",
            message: "Unknown measure.",
            retryable: false,
            relist: false,
          },
        }) as never,
      });

      const result = await executor.callTool("query_dataset", {
        dataset: "orders",
        measures: ["nope"],
      });

      expect(result.isError).toBe(true);
      expect(result._meta).not.toHaveProperty(MCP_CHART_META_KEY);
    });
  });

  describe("every customer at once (decision 0022)", () => {
    const rows = {
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: context.activationRevision,
        data: [],
        meta: { rowCount: 0 },
      },
    };
    async function sent(extra: Record<string, unknown>, dataset = "invoices") {
      const fetch = executorResponse(rows);
      const executor = createRemoteMcpExecutor(
        discovery,
        { ...context, user: { userId: "user-id" }, ...extra },
        {
          pool: {
            name: "default",
            url: new URL("https://executor.internal"),
            token: "executor-token-that-is-long-enough-to-pass",
          },
          fetch: fetch as never,
        },
      );
      await executor.callTool("query_dataset", { dataset, measures: ["revenue"] });
      return JSON.parse((fetch.mock.calls[0]![1] as RequestInit).body as string);
    }
    const scoped = { allCustomersDatasets: new Set(["invoices"]) };

    it("asks for every customer on a member's tenant-scoped dataset, and audits it", async () => {
      expect(await sent(scoped)).toMatchObject({ customers: "all", caller: "member" });
      expect(recordAllCustomersRead).toHaveBeenCalledWith("project-1", "user-id");
    });

    it("leaves other datasets, and any request with a tenant or an end user, as they were", async () => {
      expect(await sent(scoped, "orders")).not.toHaveProperty("customers");
      expect(await sent({ ...scoped, tenantId: "customer-42" })).not.toHaveProperty("customers");
      const endUser = { datasets: [], permission: {}, constraints: [] };
      const withEndUser = await sent({ ...scoped, endUser }).catch(() => ({}));
      expect(withEndUser).not.toHaveProperty("customers");
    });
  });
});
