import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  authenticateAppTenantMcpToken: vi.fn(),
  authenticateConnectorToken: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/project-target", () => ({
  listProjects: async () => [
    { id: "p", name: "Analytics", slug: "analytics", live: true, targets: 1 },
  ],
  resolveProjectTarget: vi.fn(),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: async () => undefined,
}));
vi.mock("@/lib/mcp/target-executor", () => ({
  createTargetDataExecutor: () => ({
    listTools: async () => ({ tools: [] }),
    callTool: vi.fn(),
  }),
}));
vi.mock("@/lib/tenant-mcp/authenticate", () => ({
  authenticateAppTenantMcpToken: mocks.authenticateAppTenantMcpToken,
}));
vi.mock("./draft-runner", () => ({ connectorDraftTools: () => ({ tools: [], run: vi.fn() }) }));
vi.mock("./oauth", () => ({
  CONNECTOR_PATH: "/mcp",
  authenticateConnectorToken: mocks.authenticateConnectorToken,
}));

import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import { APP_CUSTOMER_DESCRIPTION } from "../endpoints/app-listing";
import { handleConnectorRequest } from "./route";

function rpc(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://cloud.hypequery.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("member connector endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "member" },
    });
  });

  it("refuses a caller without a bearer token, even with a session cookie", async () => {
    const response = await handleConnectorRequest(
      rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { cookie: "session=abc" }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://cloud.hypequery.com/.well-known/oauth-protected-resource/mcp"',
    );
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("asks a client to retry, not sign in, when its token can't be checked right now", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.authenticateConnectorToken.mockRejectedValueOnce(
      new TokenVerificationUnavailableError(429),
    );
    const response = await handleConnectorRequest(
      rpc(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: `Bearer hqmcp_${"a".repeat(40)}` },
      ),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    // No invalid_token challenge: that tells a client to discard the token.
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("points a caller on the app origin at that origin's metadata", async () => {
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", "https://mcp.hypequery.com");
    const request = rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const onApp = new Request("https://mcp.hypequery.com/mcp", {
      method: "POST",
      headers: { ...Object.fromEntries(request.headers), host: "mcp.hypequery.com" },
      body: await request.text(),
    });
    const response = await handleConnectorRequest(onApp);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.hypequery.com/.well-known/oauth-protected-resource/mcp"',
    );
    // The app origin's /mcp still points at its own.
    const onCloud = await handleConnectorRequest(
      rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    );
    expect(onCloud.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://cloud.hypequery.com/.well-known/oauth-protected-resource/mcp"',
    );
    vi.unstubAllEnvs();
  });

  it("authenticates a bearer token without the cookie beside it", async () => {
    await handleConnectorRequest(
      rpc(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: "Bearer not-a-session", cookie: "session=abc" },
      ),
    );

    const [seen] = mocks.getOrganizationRequestContext.mock.calls[0] as [Request];
    expect(seen.headers.get("authorization")).toBe("Bearer not-a-session");
    expect(seen.headers.has("cookie")).toBe(false);
  });

  it("introduces itself with connector instructions and lists projects as the member", async () => {
    const bearer = { authorization: "Bearer session-token" };
    const initialize = await handleConnectorRequest(
      rpc(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
        bearer,
      ),
    );
    const init = (await initialize.json()) as {
      result: {
        instructions: string;
        serverInfo: Record<string, unknown>;
        capabilities: { prompts?: object };
      };
    };
    // What the directory and the client show for the app.
    expect(init.result.serverInfo).toMatchObject({
      name: "hypequery",
      title: "hypequery",
      websiteUrl: "https://hypequery.com",
      icons: expect.arrayContaining([
        expect.objectContaining({ src: "https://cloud.hypequery.com/icon-512.png" }),
      ]),
    });
    expect(init.result.serverInfo.description).toEqual(expect.any(String));
    expect(init.result.capabilities.prompts).toBeDefined();
    expect(init.result.instructions).toContain("projects_list");

    const call = await handleConnectorRequest(
      rpc(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "projects_list", arguments: {} },
        },
        bearer,
      ),
    );
    const result = (await call.json()) as { result: { structuredContent: unknown } };
    expect(result.result.structuredContent).toEqual({
      projects: [{ name: "Analytics", slug: "analytics", live: true }],
    });
  });

  it("tells a customer what a customer can do, not what a member manages", async () => {
    mocks.authenticateAppTenantMcpToken.mockResolvedValue({
      ok: true,
      principal: { subject: "customer-user", roles: [], scopes: [] },
      credential: { projectId: "project-id", credentialId: "credential-id" },
      tenantId: "tenant-a",
      subject: "customer-user",
      permissionSet: { datasets: {} },
      constraints: [],
      target: { organization: "acme", project: "analytics", environment: "production" },
    });
    const response = await handleConnectorRequest(
      rpc(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
        { authorization: "Bearer hqmcu_customer-token" },
      ),
    );
    const init = (await response.json()) as {
      result: { serverInfo: { name: string; description: string } };
    };
    expect(init.result.serverInfo.name).toBe("hypequery");
    expect(init.result.serverInfo.description).toBe(APP_CUSTOMER_DESCRIPTION);
    // Only the data tools and feedback are offered, so nothing about managing.
    expect(init.result.serverInfo.description).not.toMatch(/manage|set up|project/i);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("serves the onboard prompt", async () => {
    const response = await handleConnectorRequest(
      rpc(
        {
          jsonrpc: "2.0",
          id: 3,
          method: "prompts/get",
          params: { name: "onboard", arguments: { project: "analytics" } },
        },
        { authorization: "Bearer session-token" },
      ),
    );
    const body = (await response.json()) as {
      result: { messages: { content: { text: string } }[] };
    };
    expect(body.result.messages[0]!.content.text).toContain("`analytics`");
  });
});
