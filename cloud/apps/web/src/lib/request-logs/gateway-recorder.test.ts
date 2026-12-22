import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordGatewayRequest: vi.fn(),
  recordBillableUsage: vi.fn(),
  billablePlan: vi.fn(),
}));

vi.mock("./store", () => ({ recordGatewayRequest: mocks.recordGatewayRequest }));
vi.mock("@/lib/usage-metering/recorder", () => ({
  METERING_UNAVAILABLE_CODE: "HQ_CLOUD_METERING_UNAVAILABLE",
  recordBillableUsage: mocks.recordBillableUsage,
}));
// The plan comes from the execution allowance's cache.
vi.mock("@/lib/limits/execution-allowance", () => ({
  datasetExecutionAllowance: () => ({ billablePlan: mocks.billablePlan }),
}));

import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { createGatewayInvocationRecord } from "./gateway-recorder";
import {
  gatewayInvocationMetricSnapshot,
  resetGatewayInvocationMetricsForTest,
} from "./operational";

describe("Gateway invocation recorder", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetGatewayInvocationMetricsForTest();
  });

  it("does not change the customer response when persistence fails", async () => {
    const providerFailure = new Error("postgres password=secret is unavailable");
    mocks.recordGatewayRequest.mockRejectedValue(providerFailure);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const response = Response.json({ data: [] });
    const record = createGatewayInvocationRecord({
      requestId: "request-id",
      traceId: "b".repeat(32),
      projectId: "project-id",
      transport: "rest",
      operation: "dataset-query",
      method: "POST",
      path: "/api/analytics/orders/query",
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
    });
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 0, activeRecords: 1 });

    await expect(record.finish(response)).resolves.toBeNull();
    await expect(record.finish(response)).resolves.toBeNull();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: [] });
    expect(JSON.stringify(error.mock.calls)).not.toContain("password=secret");
    expect(error).toHaveBeenCalledWith(
      "Gateway request log failed.",
      expect.objectContaining({
        event: "gateway_invocation_record_dropped",
        metric: "gateway_request_log_dropped_total",
        requestId: "request-id",
        traceId: "b".repeat(32),
      }),
    );
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 1, activeRecords: 0 });
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("persists billable usage before best-effort history, even when history fails", async () => {
    const order: string[] = [];
    mocks.recordBillableUsage.mockImplementation(async () => {
      order.push("usage");
    });
    mocks.recordGatewayRequest.mockImplementation(async () => {
      order.push("history");
      throw new Error("history store unavailable");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record = createGatewayInvocationRecord({
      requestId: "billable-request",
      traceId: "d".repeat(32),
      projectId: "project-id",
      transport: "mcp",
      operation: "dataset-query",
      method: "MCP",
      path: "/query_dataset",
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
    });
    await record.finish(Response.json({ data: [] }), { outcomeCategory: "success" });
    expect(order).toEqual(["usage", "history"]);
    expect(mocks.recordBillableUsage).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "billable-request", transport: "mcp" }),
    );
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 1, activeRecords: 0 });
  });

  it("reports the plan usage the ledger write counted, and none for the trial", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const start = (requestId: string) =>
      createGatewayInvocationRecord({
        requestId,
        traceId: "e".repeat(32),
        projectId: "project-id",
        transport: "rest",
        operation: "dataset-query",
        method: "POST",
        path: "/api/analytics/orders/query",
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: "credential-id",
      });
    mocks.billablePlan.mockReturnValueOnce({ plan: "starter", includedExecutions: 1_000_000 });
    mocks.recordBillableUsage.mockResolvedValueOnce({
      organizationId: "org-recorder",
      month: "2026-11-01",
      plan: "starter",
      executions: 1_000_250,
      overageExecutions: 250,
    });
    await expect(
      start("over-allowance").finish(Response.json({ data: [] }), { outcomeCategory: "success" }),
    ).resolves.toMatchObject({
      plan: "starter",
      executions: 1_000_250,
      includedExecutions: 1_000_000,
      overageExecutions: 250,
      executionCap: 10_000_000,
      warning: "overage",
    });
    // The ledger write is told the plan it was admitted under and its allowance.
    expect(mocks.recordBillableUsage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requestId: "over-allowance",
        plan: { plan: "starter", includedExecutions: 1_000_000 },
      }),
    );

    mocks.recordBillableUsage.mockResolvedValueOnce({
      organizationId: "org-recorder-beta",
      month: "2026-11-01",
      plan: "beta",
      executions: 50_000,
      overageExecutions: 0,
    });
    await expect(
      start("beta").finish(Response.json({ data: [] }), { outcomeCategory: "success" }),
    ).resolves.toBeNull();
  });

  it("reports no plan usage to an embedded end user or tenant grant", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.billablePlan.mockReturnValue({ plan: "starter", includedExecutions: 1_000_000 });
    mocks.recordBillableUsage.mockResolvedValue({
      organizationId: "org-recorder",
      month: "2026-11-01",
      plan: "starter",
      executions: 1_000_250,
      overageExecutions: 250,
    });
    const endUser = createGatewayInvocationRecord(
      {
        requestId: "end-user-over-allowance",
        traceId: "e".repeat(32),
        projectId: "project-id",
        transport: "mcp",
        operation: "dataset-query",
        method: "MCP",
        path: "/tools/query_dataset",
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: "credential-id",
        tenantId: "acme",
      },
      { endUserSubject: "user@acme.example" },
    );
    await expect(
      endUser.finish(Response.json({ data: [] }), { outcomeCategory: "success" }),
    ).resolves.toBeNull();
    // Still metered, as overage, against the organisation's plan.
    expect(mocks.recordBillableUsage).toHaveBeenCalledWith(
      expect.objectContaining({ plan: { plan: "starter", includedExecutions: 1_000_000 } }),
    );
  });

  it("meters the tenant and a digest of the end user, never the subject itself", async () => {
    mocks.recordBillableUsage.mockResolvedValue(undefined);
    mocks.recordGatewayRequest.mockResolvedValue(undefined);
    const start = {
      traceId: "e".repeat(32),
      projectId: "project-id",
      transport: "rest" as const,
      operation: "dataset-query" as const,
      method: "POST",
      path: "/api/analytics/orders/query",
      cacheStatus: "not-applicable" as const,
      actorKind: "credential" as const,
      actorId: "credential-id",
      tenantId: "acme",
    };
    const endUser = createGatewayInvocationRecord(
      { ...start, requestId: "end-user-request" },
      { endUserSubject: "user@acme.example" },
    );
    const apiKey = createGatewayInvocationRecord({ ...start, requestId: "api-key-request" });
    await endUser.finish(Response.json({ data: [] }), { outcomeCategory: "success" });
    await apiKey.finish(Response.json({ data: [] }), { outcomeCategory: "success" });

    const [metered, unattributed] = mocks.recordBillableUsage.mock.calls.map(([event]) => event);
    expect(metered).toMatchObject({
      tenantKey: "acme",
      subjectHash: usageSubjectHash("project-id", "acme", "user@acme.example"),
    });
    expect(metered.subjectHash).toMatch(/^[0-9a-f]{64}$/);
    expect(unattributed).toMatchObject({ tenantKey: "acme", subjectHash: null });
    expect(JSON.stringify(mocks.recordGatewayRequest.mock.calls)).not.toContain("user@acme");
    expect(JSON.stringify(mocks.recordBillableUsage.mock.calls)).not.toContain("user@acme");
  });

  it("logs the end user as the same digest the ledger meters", async () => {
    mocks.recordBillableUsage.mockResolvedValue(undefined);
    mocks.recordGatewayRequest.mockResolvedValue(undefined);
    const record = createGatewayInvocationRecord(
      {
        requestId: "logged-end-user",
        traceId: "e".repeat(32),
        projectId: "project-id",
        transport: "mcp",
        operation: "dataset-query",
        method: "MCP",
        path: "/query_dataset",
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: "credential-id",
        tenantId: "acme",
        tenantMcpGrantId: "grant-1",
      },
      { endUserSubject: "user@acme.example" },
    );
    await record.finish(Response.json({ data: [] }), { outcomeCategory: "success" });

    const [logged] = mocks.recordGatewayRequest.mock.calls[0]!;
    const [metered] = mocks.recordBillableUsage.mock.calls[0]!;
    expect(logged).toMatchObject({
      actorId: "credential-id",
      tenantMcpGrantId: "grant-1",
      endUserSubjectHash: metered.subjectHash,
    });
    expect(JSON.stringify(logged)).not.toContain("user@acme");
  });

  it.each(["dataset-list", "dataset-schema"] as const)(
    "never bills a successful %s discovery call, but logs it",
    async (operation) => {
      mocks.recordGatewayRequest.mockResolvedValue(undefined);
      const record = createGatewayInvocationRecord(
        {
          requestId: `discovery-${operation}`,
          traceId: "f".repeat(32),
          projectId: "project-id",
          transport: "mcp",
          operation,
          datasetName: operation === "dataset-schema" ? "orders" : null,
          method: "MCP",
          path: "/list_datasets",
          cacheStatus: "not-applicable",
          actorKind: "credential",
          actorId: "credential-id",
          tenantId: "acme",
        },
        { endUserSubject: "user@acme.example" },
      );
      await record.finish(Response.json({ content: [] }), { outcomeCategory: "success" });

      expect(mocks.recordBillableUsage).not.toHaveBeenCalled();
      expect(mocks.recordGatewayRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          operation,
          outcomeCategory: "success",
          endUserSubjectHash: usageSubjectHash("project-id", "acme", "user@acme.example"),
        }),
      );
    },
  );

  it("withholds a successful result when its billable event is not durable", async () => {
    mocks.recordBillableUsage.mockRejectedValue(new Error("database password=secret failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record = createGatewayInvocationRecord({
      requestId: "unmetered-request",
      traceId: "f".repeat(32),
      projectId: "project-id",
      transport: "rest",
      operation: "dataset-query",
      method: "POST",
      path: "/orders/query",
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
    });
    await expect(
      record.finish(Response.json({ data: [] }), { outcomeCategory: "success", responseRows: 3 }),
    ).rejects.toThrow("database password=secret failed");
    // The request ID the caller was refused with still resolves in history,
    //as the 503 they received rather than the withheld success.
    expect(mocks.recordGatewayRequest).toHaveBeenCalledTimes(1);
    expect(mocks.recordGatewayRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "unmetered-request",
        status: 503,
        outcomeCategory: "executor-unavailable",
        failureCode: "HQ_CLOUD_METERING_UNAVAILABLE",
        responseRows: null,
      }),
    );
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 0, activeRecords: 0 });
  });

  it("keeps the metering error when the refused request's history write fails too", async () => {
    const metering = new Error("ledger unavailable");
    mocks.recordBillableUsage.mockRejectedValue(metering);
    mocks.recordGatewayRequest.mockRejectedValue(new Error("history unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record = createGatewayInvocationRecord({
      requestId: "unmetered-unlogged-request",
      traceId: "f".repeat(32),
      projectId: "project-id",
      transport: "mcp",
      operation: "dataset-query",
      method: "MCP",
      path: "/query_dataset",
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
    });
    await expect(
      record.finish(Response.json({ data: [] }), { outcomeCategory: "success" }),
    ).rejects.toBe(metering);
    expect(mocks.recordGatewayRequest).toHaveBeenCalledTimes(1);
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 1, activeRecords: 0 });
  });

  it("does not meter failures, cancellation, or cached responses", async () => {
    const base = {
      traceId: "e".repeat(32),
      projectId: "project-id",
      transport: "rest" as const,
      operation: "dataset-query" as const,
      method: "POST",
      path: "/orders/query",
      actorKind: "credential" as const,
      actorId: "credential-id",
    };
    await createGatewayInvocationRecord({
      ...base,
      requestId: "failed",
      cacheStatus: "not-applicable",
    }).finish(Response.json({}, { status: 400 }), { outcomeCategory: "input-invalid" });
    await createGatewayInvocationRecord({
      ...base,
      requestId: "cancelled",
      cacheStatus: "not-applicable",
    }).finish(Response.json({}, { status: 499 }), { outcomeCategory: "cancelled" });
    await createGatewayInvocationRecord({
      ...base,
      requestId: "cached",
      cacheStatus: "hit",
    }).finish(Response.json({ data: [] }), { outcomeCategory: "success" });
    expect(mocks.recordBillableUsage).not.toHaveBeenCalled();
  });

  it("drains concurrent recorders and counts partial persistence failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    let writes = 0;
    mocks.recordGatewayRequest.mockImplementation(async () => {
      writes += 1;
      if (writes % 3 === 0) throw new Error("database unavailable");
    });

    const records = Array.from({ length: 30 }, (_, index) =>
      createGatewayInvocationRecord({
        requestId: `request-${index}`,
        traceId: index.toString(16).padStart(32, "0"),
        projectId: "project-id",
        transport: "rest",
        operation: "dataset-query",
        method: "POST",
        path: "/api/analytics/orders/query",
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: "credential-id",
      }),
    );

    await expect(
      Promise.all(records.map((record) => record.finish(Response.json({ data: [] })))),
    ).resolves.toHaveLength(30);
    expect(gatewayInvocationMetricSnapshot()).toEqual({ droppedRecords: 10, activeRecords: 0 });
  });
});

it("returns the customer response when persistence never settles", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.recordGatewayRequest.mockReturnValue(new Promise(() => undefined));
  try {
    const response = new Response(null, { status: 204 });
    const record = createGatewayInvocationRecord({
      requestId: "request-id",
      traceId: "c".repeat(32),
      projectId: "project-id",
      transport: "rest",
      operation: "dataset-query",
      method: "POST",
      path: "/orders/query",
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
    });
    const done = vi.fn();
    const finishing = record.finish(response).then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await finishing;
    expect(done).toHaveBeenCalledOnce();
    expect(response.status).toBe(204);
  } finally {
    vi.useRealTimers();
  }
});
