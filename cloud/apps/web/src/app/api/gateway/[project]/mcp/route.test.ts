import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import { resetAuthorizedDiscoveryCache } from "@/lib/mcp/discovery-cache";

const mocks = vi.hoisted(() => ({
  authorizeMcpRequest: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  current: vi.fn(),
  gatewayOptions: [] as { principal?: unknown }[],
  executionContexts: [] as { tenantId?: string }[],
  invokeExecutionService: vi.fn(),
}));

// Mocked so the route's import graph does not reach the database module,
// which validates the server environment at import time.
vi.mock("@/lib/mcp/sessions", () => ({
  openMcpSession: vi.fn(async () => ({
    id: "session-1",
    projectId: "env-1",
    listedActivationRevision: null,
  })),
  readMcpSession: vi.fn(async () => ({
    ok: true,
    session: { id: "session-1", projectId: "env-1", listedActivationRevision: null },
  })),
  recordListedGeneration: vi.fn(async () => undefined),
  closeMcpSession: vi.fn(async () => true),
}));

vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.current,
}));

vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.createGatewayInvocationRecord,
}));

vi.mock("@/lib/execution/executor-client", () => ({
  invokeExecutionService: mocks.invokeExecutionService,
}));

vi.mock("@/lib/mcp/authorization", async (original) => ({
  ...(await original<typeof import("@/lib/mcp/authorization")>()),
  authorizeMcpRequest: mocks.authorizeMcpRequest,
}));

// Wrapped rather than replaced: the gateway still answers for real, and the
// options it was handed stay observable.
vi.mock("@/lib/mcp/gateway", async (original) => {
  const actual = await original<typeof import("@/lib/mcp/gateway")>();
  return {
    ...actual,
    handleMcpGatewayRequest: (
      request: Request,
      options: Parameters<typeof actual.handleMcpGatewayRequest>[1],
    ) => {
      mocks.gatewayOptions.push(options);
      return actual.handleMcpGatewayRequest(request, options);
    },
  };
});

vi.mock("@/lib/mcp/execution", async (original) => {
  const actual = await original<typeof import("@/lib/mcp/execution")>();
  return {
    ...actual,
    createRemoteMcpExecutor: (...args: Parameters<typeof actual.createRemoteMcpExecutor>) => {
      mocks.executionContexts.push(args[1]);
      return actual.createRemoteMcpExecutor(...args);
    },
  };
});

import { GET, POST } from "./route";

const ENDPOINT = "https://cloud.example.com/api/gateway/acme/mcp";
const params = Promise.resolve({ project: "acme" });

function ping(headers: Record<string, string> = {}): Request {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // Sessions are required after initialize, so a realistic request has one.
      "mcp-session-id": "session-1",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
}

function authorized() {
  return {
    ok: true,
    context: {
      principal: { subject: "cred-1", roles: [], scopes: [MCP_REQUIRED_SCOPE] },
      projectId: "env-1",
      actor: { kind: "credential", credentialId: "cred-1" },
    },
  };
}

describe("MCP gateway route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.gatewayOptions.length = 0;
    mocks.executionContexts.length = 0;
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example.com");
    mocks.authorizeMcpRequest.mockResolvedValue(authorized());
    mocks.createGatewayInvocationRecord.mockReturnValue({
      requestId: "request-id",
      finish: vi.fn(async () => undefined),
    });
    // No active release by default: discovery answers with an empty catalog,
    // which is what a project that has not deployed yet actually has.
    mocks.current.mockResolvedValue(undefined);
    resetAuthorizedDiscoveryCache();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("answers an authorized call", async () => {
    const response = await POST(ping(), { params });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ jsonrpc: "2.0", id: 1 });
  });

  it("hands the resolved target to authorization", async () => {
    await POST(ping(), { params });

    expect(mocks.authorizeMcpRequest).toHaveBeenCalledWith(expect.anything(), {
      project: "acme",
      environment: "production",
    });
  });

  it("carries the authorized principal into the gateway", async () => {
    await POST(ping(), { params });

    // The catalog and the data plane read it from here rather than re-deriving who is
    // asking, so it has to survive the hand-off.
    expect(mocks.gatewayOptions).toHaveLength(1);
    expect(mocks.gatewayOptions[0]?.principal).toEqual(authorized().context);
  });

  it("passes verified tenant context into hosted execution", async () => {
    mocks.current.mockResolvedValue({
      activationRevision: "a".repeat(64),
      releaseIdentity: "b".repeat(64),
      deployment: { kind: "hypequery-deployment", version: 2, datasets: [] },
    });
    mocks.authorizeMcpRequest.mockResolvedValue({
      ...authorized(),
      context: { ...authorized().context, tenantId: "customer-42" },
    });
    expect((await POST(ping(), { params })).status).toBe(200);
    expect(mocks.executionContexts).toContainEqual(
      expect.objectContaining({ tenantId: "customer-42" }),
    );
  });

  // -- refusals -------------------------------------------------------------

  it("challenges an invalid credential with somewhere to go next", async () => {
    mocks.authorizeMcpRequest.mockResolvedValue({ ok: false, reason: "invalid-credential" });

    const response = await POST(ping(), { params });

    expect(response.status).toBe(401);
    // The client learns where the metadata is, which is how it bootstraps.
    expect(response.headers.get("WWW-Authenticate")).toBe(
      'Bearer error="invalid_token", resource_metadata=' +
        '"https://cloud.example.com/.well-known/oauth-protected-resource' +
        '/api/gateway/acme/mcp"',
    );
  });

  it("points a customer-host refusal at metadata on that exact resource host", async () => {
    mocks.authorizeMcpRequest.mockResolvedValue({ ok: false, reason: "unauthenticated" });
    const request = new Request("https://orders-123.hypequery.app/mcp", { method: "POST" });

    const response = await POST(request, { params });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      "https://orders-123.hypequery.app/.well-known/oauth-protected-resource/mcp",
    );
  });

  it("names a missing scope rather than pretending the endpoint is absent", async () => {
    mocks.authorizeMcpRequest.mockResolvedValue({ ok: false, reason: "missing-scope" });

    const response = await POST(ping(), { params });

    // The holder of a valid credential can act on this: mint one with the scope.
    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    expect((await response.json()).error.message).toContain(MCP_REQUIRED_SCOPE);
  });

  it("refuses an untrusted origin without a challenge", async () => {
    mocks.authorizeMcpRequest.mockResolvedValue({ ok: false, reason: "untrusted-origin" });

    const response = await POST(ping(), { params });

    expect(response.status).toBe(403);
    // Nothing about authenticating differently would help a forged origin.
    expect(response.headers.get("WWW-Authenticate")).toBeNull();
  });

  it("reports a target the caller may not see as absent", async () => {
    mocks.authorizeMcpRequest.mockResolvedValue({ ok: false, reason: "unknown-target" });

    const response = await POST(ping(), { params });

    expect(response.status).toBe(404);
    expect(response.headers.get("WWW-Authenticate")).toBeNull();
  });

  it("is available in production", async () => {
    vi.stubEnv("NODE_ENV", "production");

    expect((await POST(ping(), { params })).status).toBe(200);
    expect(mocks.authorizeMcpRequest).toHaveBeenCalledOnce();
  });

  it("reports an unusable target as absent before authorizing", async () => {
    const response = await POST(ping(), {
      params: Promise.resolve({ project: "Not A Project" }),
    });

    expect(response.status).toBe(404);
    expect(mocks.authorizeMcpRequest).not.toHaveBeenCalled();
  });

  it("offers no server-initiated stream", async () => {
    const response = await GET(new Request(ENDPOINT), { params });

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toContain("POST");
  });
});

describe("MCP gateway route, active generation", () => {
  const REVISION = "a".repeat(64);

  function snapshot(revision = REVISION) {
    return {
      activationRevision: revision,
      releaseIdentity: "b".repeat(64),
      deployment: {
        kind: "hypequery-deployment",
        version: 2,
        datasets: [],
      },
    };
  }

  async function listTools(headers: Record<string, string> = {}) {
    return POST(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": "session-1",
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { params },
    );
  }

  async function callTool(name: string, args: Record<string, unknown> = {}) {
    return POST(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-session-id": "session-1",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      { params },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example.com");
    mocks.gatewayOptions.length = 0;
    mocks.executionContexts.length = 0;
    mocks.authorizeMcpRequest.mockResolvedValue(authorized());
    mocks.current.mockResolvedValue(snapshot());
    resetAuthorizedDiscoveryCache();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("lists tools stamped with the generation they came from", async () => {
    const response = await listTools();

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
      // Every project endpoint lets its caller report a problem.
      "hypequery_feedback",
    ]);
    expect(body.result._meta).toMatchObject({
      "com.hypequery/activationRevision": REVISION,
      "com.hypequery/toolMode": "catalog",
    });
  });

  it("discovers and queries a tenant-required dataset only for verified tenant context", async () => {
    const Invoices = dataset("invoices", {
      source: "analytics.invoices",
      tenantKey: "tenant_id",
      dimensions: {
        tenantId: dimension.string({ column: "tenant_id" }),
        amount: dimension.number(),
      },
      measures: { total: measure.sum("amount") },
    });
    const published = {
      ...buildProtocolDatasetContract(
        Invoices as never,
        {
          endpoint: {
            path: "/api/datasets/invoices/query",
            access: { kind: "authenticated", roles: [], scopes: [] },
            tenant: { kind: "required", mode: "auto-inject", column: "tenant_id" },
          },
        } as never,
      ),
    };
    delete (published as { metrics?: unknown }).metrics;
    mocks.current.mockResolvedValue({
      ...snapshot(),
      deployment: { kind: "hypequery-deployment", version: 2, datasets: [published] },
    });

    const noTenant = await callTool("list_datasets");
    expect(noTenant.status).toBe(200);
    expect(JSON.stringify((await noTenant.json()).result)).not.toContain("invoices");

    mocks.authorizeMcpRequest.mockResolvedValue({
      ...authorized(),
      context: { ...authorized().context, tenantId: "customer-42" },
    });
    const listed = await callTool("list_datasets");
    expect(JSON.stringify((await listed.json()).result)).toContain("invoices");

    mocks.invokeExecutionService.mockResolvedValue({
      ok: true,
      result: { data: [{ total: "10" }], meta: { rowCount: 1 } },
    });
    const queried = await callTool("query_dataset", {
      dataset: "invoices",
      measures: ["total"],
      tenantId: "forged-customer-43",
    });
    expect(queried.status).toBe(200);
    const invocation = mocks.invokeExecutionService.mock.calls[0]?.[0]?.request;
    expect(invocation?.tenantId).toBe("customer-42");
    expect(invocation?.operation?.tenantId).toBeUndefined();
    // The answer names the request it was logged as, and the chart
    // the chat would draw for it, through the transport.
    expect((await queried.json()).result._meta).toMatchObject({
      "com.hypequery/requestId": invocation?.requestId,
      "com.hypequery/chart": { type: "kpi", y: ["total"] },
    });
    expect(mocks.createGatewayInvocationRecord).toHaveBeenLastCalledWith(
      expect.objectContaining({ requestId: invocation?.requestId, transport: "mcp" }),
      expect.anything(),
    );
  });

  it("refuses a caller pinned to a generation that is no longer active", async () => {
    const response = await listTools({ "x-hypequery-activation-revision": "c".repeat(64) });

    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error.code).toBe(-32001);
    // The replacement revision is not disclosed: a stale caller learns that it
    // is stale, not what it is now missing.
    expect(JSON.stringify(body)).not.toContain(REVISION);
  });

  it("serves a caller pinned to the generation that is still active", async () => {
    const response = await listTools({ "x-hypequery-activation-revision": REVISION });

    expect(response.status).toBe(200);
  });

  it("checks the pin before building a catalog", async () => {
    await listTools({ "x-hypequery-activation-revision": "c".repeat(64) });

    // Nothing was handed to the gateway, so a stale caller cannot probe the
    // generation it may not use.
    expect(mocks.gatewayOptions).toHaveLength(0);
  });

  it("answers an empty catalog when nothing is deployed", async () => {
    mocks.current.mockResolvedValue(undefined);

    const response = await listTools();

    expect(response.status).toBe(200);
    const body = await response.json();
    // The three data tools, and hypequery_feedback to report the empty catalog.
    expect(body.result.tools).toHaveLength(4);
    // No provenance, because there is no generation to pin to.
    expect(body.result._meta).toBeUndefined();
  });

  it("reports an unpreparable deployment as unavailable, not as absent", async () => {
    mocks.current.mockRejectedValue(new Error("postgres is down"));

    const response = await listTools();

    expect(response.status).toBe(503);
    expect((await response.json()).error.message).not.toContain("postgres");
  });
});
