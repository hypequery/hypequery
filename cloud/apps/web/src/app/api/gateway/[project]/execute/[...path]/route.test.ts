import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  authenticateGatewayCredential: vi.fn(),
  // Untyped on purpose: inferring from a default implementation would fix the
  // return type to that default, and these are reassigned per test.
  current: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  extractGatewayBearerToken: vi.fn(),
  getSession: vi.fn(),
  isSameOriginRequest: vi.fn(),
  // Unset, it answers undefined: no customer is disabled.
  isTenantDisabled: vi.fn(),
  finishInvocation: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
}));

vi.mock("@/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/limits/shared-limiter", () => ({
  gatewayExecutionLimiter: { acquire: mocks.acquire },
  datasetExecutionLimiter: { acquire: mocks.acquire },
}));
vi.mock("@/lib/gateway-credentials/store", () => ({
  authenticateGatewayCredential: mocks.authenticateGatewayCredential,
}));
vi.mock("@/lib/embed-access/disabled-tenant", () => ({
  isTenantDisabled: mocks.isTenantDisabled,
}));
vi.mock("@/lib/gateway-credentials/token", () => ({
  extractGatewayBearerToken: mocks.extractGatewayBearerToken,
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.createGatewayInvocationRecord,
}));
// Mocked so the route's import graph does not reach the database module, which
// validates the server environment at import time.
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.current,
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));

import { GET, POST } from "./route";
import { MeteringUnavailableError } from "@/lib/usage-metering/recorder";

const context = {
  params: Promise.resolve({
    project: "acme:analytics",
    path: ["api", "analytics", "health"],
  }),
};

/** A contract publishing a dataset at the requested path. */
const REVISION = "a".repeat(64);

function datasetDeployment() {
  return {
    activationRevision: REVISION,
    deployment: {
      kind: "hypequery-deployment",
      version: 2,
      datasets: [{ name: "orders", endpoint: { path: "/api/analytics/health" } }],
    },
  };
}

/** A contract publishing nothing at the requested path. */
function emptyDeployment() {
  return {
    deployment: { kind: "hypequery-deployment", version: 2, datasets: [] },
  };
}

function request(method: "GET" | "POST" = "GET") {
  return new Request(
    "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
    {
      method,
      ...(method === "POST"
        ? {
            headers: {
              "content-type": "application/json",
              origin: "https://cloud.hypequery.com",
            },
            body: "{}",
          }
        : {}),
    },
  );
}

function arrangeAuthorizedRequest() {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
  mocks.extractGatewayBearerToken.mockReturnValue(null);
  mocks.isSameOriginRequest.mockReturnValue(true);
  mocks.resolveDeploymentTargetAccess.mockResolvedValue({
    projectId: "project-id",
    organizationId: "organization-id",
  });
  mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
  mocks.finishInvocation.mockResolvedValue(undefined);
  mocks.createGatewayInvocationRecord.mockReturnValue({
    requestId: "request-id",
    finish: mocks.finishInvocation,
  });
  mocks.current.mockResolvedValue(datasetDeployment());
  mocks.dispatchDatasetRequest.mockResolvedValue(Response.json({ data: [], meta: {} }));
}

describe("Gateway execution route", () => {
  beforeEach(arrangeAuthorizedRequest);

  it("returns a retryable refusal when a successful execution cannot be metered", async () => {
    mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: "success", responseRows: 1 });
      return Response.json({ data: [{ id: 1 }] });
    });
    mocks.finishInvocation.mockRejectedValueOnce(new MeteringUnavailableError());

    const response = await GET(request(), context);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(await response.json()).toMatchObject({
      error: { code: "HQ_CLOUD_METERING_UNAVAILABLE" },
    });
    expect(response.headers.get("x-hypequery-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("refuses a paid plan at its monthly cap with a 402 and its own code", async () => {
    const { planLimitRefusal } = await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    for (const plan of ["starter", "pro"] as const) {
      const refusal = planLimitRefusal("executionCap", plan, PLAN_CATALOG[plan], new Date());
      mocks.acquire.mockReturnValueOnce({
        allowed: false,
        retryAfterSeconds: 86_400,
        plan: refusal,
      });

      const response = await GET(request(), context);
      expect(response.status).toBe(402);
      // One status for every plan refusal; the message names the renewal date.
      expect(response.headers.get("retry-after")).toBeNull();
      expect(await response.json()).toEqual({
        error: {
          code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
          message: expect.stringContaining("executions a month the"),
        },
      });
      expect(mocks.finishInvocation).toHaveBeenLastCalledWith(response, {
        outcomeCategory: "gateway-capacity",
        failureCode: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      });
    }
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("serves past the allowance and states the usage and warning in headers", async () => {
    mocks.finishInvocation.mockResolvedValueOnce({
      plan: "starter",
      month: "2026-11-01",
      executions: 1_000_042,
      includedExecutions: 1_000_000,
      overageExecutions: 42,
      executionCap: 10_000_000,
      warning: "overage",
    });

    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-hypequery-plan-executions")).toBe("1000042");
    expect(response.headers.get("x-hypequery-plan-executions-included")).toBe("1000000");
    expect(response.headers.get("x-hypequery-plan-executions-overage")).toBe("42");
    expect(response.headers.get("x-hypequery-plan-executions-cap")).toBe("10000000");
    expect(response.headers.get("x-hypequery-usage-warning")).toBe("overage");
  });

  it("adds no usage headers when the record reports none (the trial, or an end user)", async () => {
    const response = await GET(request(), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-hypequery-plan-executions")).toBeNull();
    expect(response.headers.get("x-hypequery-usage-warning")).toBeNull();
  });

  it("authorizes the target and logs the dispatched request", async () => {
    const response = await GET(request(), context);

    expect(mocks.resolveDeploymentTargetAccess).toHaveBeenCalledWith(
      { kind: "session", userId: "user-id" },
      { project: "acme:analytics", environment: "production" },
    );
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: expect.any(String),
        traceId: expect.stringMatching(/^[0-9a-f]{32}$/),
        projectId: "project-id",
        method: "GET",
        path: "/api/analytics/health",
        actorKind: "session",
        actorId: "user-id",
      }),
      { endUserSubject: undefined },
    );
    expect(mocks.finishInvocation).toHaveBeenCalledWith(response, {
      datasetName: "orders",
      activationRevision: REVISION,
      releaseIdentity: undefined,
    });
    expect(response.headers.get("x-hypequery-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    // The answer's request ID is its request-history row's.
    expect(response.headers.get("x-hypequery-request-id")).toBe(
      mocks.createGatewayInvocationRecord.mock.calls[0]![0].requestId,
    );
    expect(response.headers.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });

  // A caller's trace continues into the app, with or without a tracing
  // SDK. The request id is still generated here, never taken from the caller.
  it("continues an incoming traceparent and keeps its own request id", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const incoming = `00-${traceId}-00f067aa0ba902b7-01`;
    const traced = request();
    traced.headers.set("traceparent", incoming);
    traced.headers.set("x-hypequery-request-id", "caller-chosen-id");

    const response = await GET(traced, context);

    const returned = response.headers.get("traceparent");
    expect(returned).toMatch(new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
    expect(returned).not.toBe(incoming);
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({ traceId }),
      { endUserSubject: undefined },
    );
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({ traceparent: returned }),
    );
    expect(response.headers.get("x-hypequery-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get("x-hypequery-request-id")).toBe(
      mocks.dispatchDatasetRequest.mock.calls[0]![0].requestId,
    );
  });

  it("starts a new trace when the incoming traceparent is malformed", async () => {
    const traced = request();
    traced.headers.set("traceparent", `00-${"0".repeat(32)}-00f067aa0ba902b7-01`);

    const response = await GET(traced, context);

    expect(response.headers.get("traceparent")).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(response.headers.get("traceparent")).not.toContain("0".repeat(32));
  });

  it("passes semantic failure details into the final request record", async () => {
    mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: "tenant-required", failureCode: "HQ_SEMANTIC_TENANT_REQUIRED" });
      return Response.json({ error: { type: "VALIDATION_ERROR" } }, { status: 400 });
    });
    const response = await GET(request(), context);
    expect(mocks.finishInvocation).toHaveBeenCalledWith(response, {
      datasetName: "orders",
      activationRevision: REVISION,
      releaseIdentity: undefined,
      outcomeCategory: "tenant-required",
      failureCode: "HQ_SEMANTIC_TENANT_REQUIRED",
    });
  });

  it("rejects cross-origin requests for every execution method", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);

    const crossOrigin = request();
    crossOrigin.headers.set("origin", "https://evil.example");

    const response = await GET(crossOrigin, context);

    expect(response.status).toBe(403);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.current).not.toHaveBeenCalled();
  });

  it("accepts same-origin GET requests identified by Fetch Metadata", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    const incoming = new Request(request().url, {
      headers: { "sec-fetch-site": "same-origin" },
    });

    await GET(incoming, context);

    expect(mocks.current).toHaveBeenCalled();
  });

  it("refuses a key for a customer the project disabled, before anything runs", async () => {
    const incoming = new Request(
      "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
      {
        method: "POST",
        headers: {
          authorization: "Bearer hqgw_v1_token",
          "content-type": "application/json",
          "x-hypequery-tenant-id": "customer-42",
        },
        body: "{}",
      },
    );
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      kind: "server",
      tenantAuthority: { kind: "trusted-server" },
      roles: ["analyst"],
      scopes: ["orders:read"],
    });
    mocks.isSameOriginRequest.mockReturnValue(false);
    mocks.isTenantDisabled.mockResolvedValueOnce(true);

    const response = await POST(incoming, context);

    expect(mocks.isTenantDisabled).toHaveBeenCalledWith("project-id", "customer-42");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN" },
    });
    expect(mocks.acquire).not.toHaveBeenCalled();
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("accepts a target-bound gateway credential without an app session", async () => {
    const incoming = new Request(
      "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
      {
        method: "POST",
        headers: {
          authorization: "Bearer hqgw_v1_token",
          "content-type": "application/json",
          "x-hypequery-tenant-id": "customer-42",
        },
        body: "{}",
      },
    );
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      kind: "server",
      tenantAuthority: { kind: "trusted-server" },
      roles: ["analyst"],
      scopes: ["orders:read"],
    });
    mocks.isSameOriginRequest.mockReturnValue(false);

    await POST(incoming, context);

    expect(mocks.authenticateGatewayCredential).toHaveBeenCalledWith("hqgw_v1_token", {
      project: "acme:analytics",
      environment: "production",
    });
    expect(mocks.getSession).not.toHaveBeenCalled();
    // The tenant's own rate and daily quota are spent too.
    expect(mocks.acquire).toHaveBeenCalledWith({
      projectId: "project-id",
      identity: "credential:project-id:credential-id",
      tenantKey: "customer-42",
    });
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        actorKind: "credential",
        actorId: "credential-id",
        tenantId: "customer-42",
      }),
      { endUserSubject: undefined },
    );
  });

  it("rejects a gateway credential that is not valid for the target", async () => {
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue(null);

    const response = await GET(
      new Request(
        "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
        { headers: { authorization: "Bearer hqgw_v1_token" } },
      ),
      context,
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(mocks.current).not.toHaveBeenCalled();
  });

  it("rejects an invalid tenant assertion before dispatch", async () => {
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      kind: "server",
      tenantAuthority: { kind: "trusted-server" },
      roles: [],
      scopes: [],
    });

    const response = await GET(
      new Request(
        "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
        {
          headers: {
            authorization: "Bearer hqgw_v1_token",
            "x-hypequery-tenant-id": "not a valid tenant",
          },
        },
      ),
      context,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_TENANT_INVALID" },
    });
    expect(mocks.current).not.toHaveBeenCalled();
  });

  it("requires an app session", async () => {
    mocks.getSession.mockResolvedValue(null);

    const response = await GET(request(), context);

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.resolveDeploymentTargetAccess).not.toHaveBeenCalled();
  });

  it("does not reveal targets outside the signed-in organization", async () => {
    mocks.resolveDeploymentTargetAccess.mockResolvedValue(undefined);

    const response = await GET(request(), context);

    expect(response.status).toBe(404);
    expect(mocks.current).not.toHaveBeenCalled();
  });

  it("applies identity-aware rate and concurrency admission", async () => {
    mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 12 });

    const response = await POST(request("POST"), context);

    expect(mocks.acquire).toHaveBeenCalledWith({
      projectId: "project-id",
      identity: "session:project-id:user-id",
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(mocks.current).not.toHaveBeenCalled();
    // The allowance that ran out is recorded as the failure code.
    expect(mocks.finishInvocation).toHaveBeenCalledWith(response, {
      outcomeCategory: "gateway-capacity",
      failureCode: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
    });
  });

  it("marks a refusal for want of a free slot `busy`, and a rate refusal not", async () => {
    // Each read of the clock is 20 s on, so the wait for a slot ends at once.
    const start = Date.now();
    let reads = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => start + reads++ * 20_000);
    try {
      mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 1, busy: true });
      const busy = await POST(request("POST"), context);
      expect(busy.status).toBe(429);
      expect(busy.headers.get("retry-after")).toBe("1");
      await expect(busy.json()).resolves.toEqual({
        error: {
          code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
          message: "Too many gateway requests. Try again shortly.",
          busy: true,
        },
      });
    } finally {
      clock.mockRestore();
    }
    mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 12 });
    const rate = await POST(request("POST"), context);
    await expect(rate.json()).resolves.toEqual({
      error: {
        code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
        message: "Too many gateway requests. Try again shortly.",
      },
    });
  });

  it("names a tenant's own limit when it refused the request", async () => {
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      kind: "server",
      tenantAuthority: { kind: "trusted-server" },
      roles: [],
      scopes: [],
    });
    for (const [refusedBy, code] of [
      ["tenant-rate", "HQ_CLOUD_TENANT_RATE_LIMITED"],
      ["tenant-daily-quota", "HQ_CLOUD_TENANT_DAILY_QUOTA_EXCEEDED"],
    ] as const) {
      mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 3_600, refusedBy });
      const response = await GET(
        new Request(
          "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
          {
            headers: {
              authorization: "Bearer hqgw_v1_token",
              "x-hypequery-tenant-id": "noisy-customer",
            },
          },
        ),
        context,
      );
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("3600");
      await expect(response.json()).resolves.toMatchObject({ error: { code } });
    }
    expect(mocks.current).not.toHaveBeenCalled();
  });

  it("refuses with a 402 and the plan's code once a trial's executions are used up", async () => {
    const { planLimitRefusal } = await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const plan = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, new Date());
    mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 0, plan });

    const response = await POST(request("POST"), context);

    expect(response.status).toBe(402);
    // No retry fixes it, so there is nothing to wait for.
    expect(response.headers.get("retry-after")).toBeNull();
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
        message: expect.stringContaining("free trial's 100,000 query executions are used up"),
      },
    });
    expect(mocks.current).not.toHaveBeenCalled();
    expect(mocks.finishInvocation).toHaveBeenCalledWith(response, {
      outcomeCategory: "gateway-capacity",
      failureCode: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
    });
  });

  it("tells an end user nothing about the provider's plan, keeping its code for Logs", async () => {
    const { END_USER_PLAN_LIMIT_MESSAGE, planLimitRefusal } =
      await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const { handleEndUserExecuteRequest } = await import("@/lib/gateway/execute-handler");
    const { liveGatewayTarget } = await import("@/lib/endpoints/route-target");
    const plan = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, new Date());
    mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 0, plan });

    const response = await handleEndUserExecuteRequest(
      request("POST"),
      ["api", "analytics", "health"],
      { target: liveGatewayTarget("acme:analytics"), readSnapshot: mocks.current },
      {
        projectId: "project-id",
        credentialId: "credential-id",
        subject: "end-user-1",
        tenantKey: "acme-customer",
        constraints: [],
        permission: {},
        principal: { kind: "end-user" },
      } as never,
    );

    expect(response.status).toBe(402);
    const body = await response.json();
    expect(body).toMatchObject({
      error: { code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED", message: END_USER_PLAN_LIMIT_MESSAGE },
    });
    expect(JSON.stringify(body)).not.toMatch(/trial|cal\.com|upgrade/i);
    expect(mocks.finishInvocation).toHaveBeenCalledWith(response, {
      outcomeCategory: "gateway-capacity",
      failureCode: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
    });
  });

  it("gives the tenant's quota back when the app fails the request", async () => {
    const release = vi.fn();
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.current.mockRejectedValue(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(request(), context);

    expect(response.status).toBe(503);
    expect(release).toHaveBeenCalledWith({ refundQuota: true });
  });

  it("returns a bounded error when reading the active contract fails", async () => {
    const secretError = new Error("KMS failed for password=super-secret");
    mocks.current.mockRejectedValue(secretError);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(request(), context);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "HQ_CLOUD_RUNTIME_UNAVAILABLE",
        message: "The active deployment could not be read.",
      },
    });
    expect(log).not.toHaveBeenCalledWith(expect.anything(), secretError);
    expect(JSON.stringify(log.mock.calls)).not.toContain("super-secret");
  });
});

describe("Gateway dispatch", () => {
  beforeEach(arrangeAuthorizedRequest);

  it("dispatches a published dataset to the execution service", async () => {
    const response = await GET(request(), context);

    expect(response.status).toBe(200);
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: expect.any(String),
        projectId: "project-id",
        dataset: expect.objectContaining({ name: "orders" }),
        activationRevision: REVISION,
      }),
    );
  });

  it("forwards a signed-in member as a principal for authenticated datasets", async () => {
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "organization-id",
      role: "admin",
    });

    await GET(request(), context);

    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        principal: { subject: "user-id", roles: ["admin"], scopes: [] },
      }),
    );
  });

  it("lets a member who manages keys test as a customer, and no one else", async () => {
    const asCustomer = () =>
      new Request(
        "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
        { headers: { "x-hypequery-tenant-id": "customer-42" } },
      );
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "organization-id",
      role: "admin",
    });
    await GET(asCustomer(), context);
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "customer-42" }),
    );
    mocks.dispatchDatasetRequest.mockClear();
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "organization-id",
      role: "viewer",
    });
    const refused = await GET(asCustomer(), context);
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN" },
    });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  // Configuration, not execution. The client reports an unreachable executor as
  // a closed failure; only a missing pool throws this far.
  it("reports a missing execution pool as not configured", async () => {
    const { ExecutorNotConfiguredError } = await import("@/lib/execution/executor-destination");
    mocks.dispatchDatasetRequest.mockRejectedValue(
      new ExecutorNotConfiguredError("HYPEQUERY_EXECUTOR_URL is not configured."),
    );

    const response = await GET(request(), context);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED" },
    });
  });

  it("carries the credential principal and tenant into dispatch, never the body", async () => {
    mocks.extractGatewayBearerToken.mockReturnValue("hqgw_v1_token");
    mocks.authenticateGatewayCredential.mockResolvedValue({
      credentialId: "credential-id",
      projectId: "project-id",
      kind: "server",
      tenantAuthority: { kind: "trusted-server" },
      roles: ["analyst"],
      scopes: ["orders:read"],
    });
    mocks.isSameOriginRequest.mockReturnValue(false);

    await POST(
      new Request(
        "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/health",
        {
          method: "POST",
          headers: {
            authorization: "Bearer hqgw_v1_token",
            "content-type": "application/json",
            "x-hypequery-tenant-id": "customer-42",
          },
          body: JSON.stringify({ tenantId: "attacker-tenant", measures: ["revenue"] }),
        },
      ),
      context,
    );

    const [input] = mocks.dispatchDatasetRequest.mock.calls.at(-1)!;
    expect(input).toMatchObject({
      principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
      tenantId: "customer-42",
    });
  });

  it("returns not-found when the contract publishes nothing at the path", async () => {
    mocks.current.mockResolvedValue(emptyDeployment());

    const response = await GET(request(), context);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND" },
    });
  });

  it("reports no active release rather than guessing at a path", async () => {
    mocks.current.mockResolvedValue(undefined);

    const response = await GET(request(), context);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE" },
    });
  });

  it("logs every dispatched request whatever the outcome", async () => {
    mocks.current.mockResolvedValue(emptyDeployment());

    await GET(request(), context);

    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/analytics/health" }),
      { endUserSubject: undefined },
    );
    expect(mocks.finishInvocation).toHaveBeenCalledWith(expect.objectContaining({ status: 404 }), {
      outcomeCategory: "not-found",
      failureCode: "HQ_CLOUD_GATEWAY_NOT_FOUND",
    });
  });

  it("logs no active release as the app's own outage, by its code, and refunds the quota", async () => {
    const release = vi.fn();
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.current.mockResolvedValue(undefined);

    await GET(request(), context);

    expect(mocks.finishInvocation).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }), {
      outcomeCategory: "executor-unavailable",
      failureCode: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
    });
    expect(release).toHaveBeenCalledWith({ refundQuota: true });
  });

  it("logs a failed dispatch as an internal failure with its code, not a guess from the status", async () => {
    mocks.current.mockRejectedValue(new Error("database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    await GET(request(), context);

    expect(mocks.finishInvocation).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }), {
      outcomeCategory: "unexpected-internal-failure",
      failureCode: "HQ_CLOUD_RUNTIME_UNAVAILABLE",
    });
  });
});

describe("Gateway quota settlement", () => {
  beforeEach(arrangeAuthorizedRequest);

  it("settles after the response is final: a metering failure gives the quota back", async () => {
    const order: string[] = [];
    const release = vi.fn(() => order.push("release"));
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: "success", responseRows: 1 });
      return Response.json({ data: [{ id: 1 }] });
    });
    mocks.finishInvocation.mockImplementationOnce(async () => {
      order.push("finish");
      throw new MeteringUnavailableError();
    });

    const response = await GET(request(), context);

    expect(response.status).toBe(503);
    expect(order).toEqual(["finish", "release"]);
    expect(release).toHaveBeenCalledWith({ refundQuota: true });
  });

  it("keeps the quota spent on a success", async () => {
    const release = vi.fn();
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: "success", responseRows: 1 });
      return Response.json({ data: [{ id: 1 }] });
    });

    await GET(request(), context);

    expect(release).toHaveBeenCalledWith({ refundQuota: false });
  });

  it.each([
    ["input-invalid", "HQ_SEMANTIC_INPUT_INVALID", 400],
    ["cancelled", "HQ_SEMANTIC_CANCELLED", 504],
    ["configuration-invalid", "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED", 500],
  ] as const)(
    "keeps the quota spent when the caller caused it (%s)",
    async (category, code, status) => {
      const release = vi.fn();
      mocks.acquire.mockReturnValue({ allowed: true, release });
      mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
        onOutcome({ outcomeCategory: category, failureCode: code });
        return Response.json({ error: {} }, { status });
      });

      await GET(request(), context);

      expect(release).toHaveBeenCalledWith({ refundQuota: false });
    },
  );

  it("gives the quota back when the executor is unavailable", async () => {
    const release = vi.fn();
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.dispatchDatasetRequest.mockImplementationOnce(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: "executor-unavailable", failureCode: "HQ_EXEC_SATURATED" });
      return Response.json({ error: {} }, { status: 503 });
    });

    await GET(request(), context);

    expect(release).toHaveBeenCalledWith({ refundQuota: true });
  });

  it("releases and ends the record when request logging throws unexpectedly", async () => {
    const release = vi.fn();
    mocks.acquire.mockReturnValue({ allowed: true, release });
    mocks.finishInvocation
      .mockRejectedValueOnce(new Error("unexpected"))
      .mockResolvedValue(undefined);

    await expect(GET(request(), context)).rejects.toThrow("unexpected");

    expect(release).toHaveBeenCalledWith({ refundQuota: true });
    expect(mocks.finishInvocation).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 500 }),
      {
        outcomeCategory: "unexpected-internal-failure",
        failureCode: "HQ_CLOUD_GATEWAY_INTERNAL_FAILURE",
      },
    );
  });

  it("ends the record when waiting for a slot fails", async () => {
    mocks.acquire.mockRejectedValue(new TypeError("limiter bug"));

    await expect(GET(request(), context)).rejects.toThrow("limiter bug");

    expect(mocks.finishInvocation).toHaveBeenCalledWith(expect.objectContaining({ status: 500 }), {
      outcomeCategory: "unexpected-internal-failure",
      failureCode: "HQ_CLOUD_GATEWAY_INTERNAL_FAILURE",
    });
  });
});
