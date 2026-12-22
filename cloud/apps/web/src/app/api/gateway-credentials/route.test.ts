import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createGatewayCredential: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  listGatewayCredentials: vi.fn(),
  listMcpOAuthGrants: vi.fn(),
}));

vi.mock("@/lib/gateway-credentials/store", () => ({
  createGatewayCredential: mocks.createGatewayCredential,
  listGatewayCredentials: mocks.listGatewayCredentials,
}));
vi.mock("@/lib/mcp-oauth/provider-grants", () => ({
  listMcpOAuthGrants: mocks.listMcpOAuthGrants,
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, POST } from "./route";

function context(role = "owner") {
  return {
    membership: { role },
    organization: { id: "organization-id" },
    session: { user: { id: "user-id" } },
  };
}

describe("gateway credential management route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(context());
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id" },
    });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.listMcpOAuthGrants.mockResolvedValue([]);
  });

  it("denies credential metadata to ordinary organisation members", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(context("member"));

    const response = await GET(new Request("https://cloud.hypequery.com/api/gateway-credentials"));

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.listGatewayCredentials).not.toHaveBeenCalled();
  });

  it("lists a live MCP OAuth grant for revocation beside runtime keys", async () => {
    mocks.listGatewayCredentials.mockResolvedValue([]);
    mocks.listMcpOAuthGrants.mockResolvedValue([
      {
        id: "grant-id",
        clientName: "Agent client",
        roles: ["analyst"],
        scopes: ["mcp:invoke", "orders:read"],
        tenants: ["customer-42"],
        createdAt: new Date("2026-10-02T00:00:00Z"),
        revokedAt: null,
      },
    ]);
    const response = await GET(new Request("https://cloud.hypequery.com/api/gateway-credentials"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credentials: [
        {
          id: "grant-id",
          kind: "oauth",
          label: "Agent client",
          tenantAuthority: { kind: "bound", tenants: ["customer-42"] },
          expiresAt: null,
        },
      ],
    });
  });

  it("normalizes roles and scopes before issuing a server credential", async () => {
    mocks.createGatewayCredential.mockResolvedValue({
      id: "credential-id",
      token: "hqgw_v1_secret",
    });
    const request = new Request("https://cloud.hypequery.com/api/gateway-credentials", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://cloud.hypequery.com",
      },
      body: JSON.stringify({
        label: " Production backend ",
        roles: ["analyst", "analyst", "admin"],
        scopes: ["orders:read", "metrics:read"],
        tenantAuthority: { kind: "bound", tenants: ["customer-42"] },
      }),
    });

    const response = await POST(request);

    expect(response.status).toBe(201);
    expect(mocks.createGatewayCredential).toHaveBeenCalledWith({
      projectId: "project-id",
      createdByUserId: "user-id",
      label: "Production backend",
      roles: ["admin", "analyst"],
      scopes: ["metrics:read", "orders:read"],
      tenantAuthority: { kind: "bound", tenants: ["customer-42"] },
    });
  });

  it("issues a shorter-lived test key when asked", async () => {
    mocks.createGatewayCredential.mockResolvedValue({ id: "credential-id", token: "hqgw_v1_test" });
    const response = await POST(
      new Request("https://cloud.hypequery.com/api/gateway-credentials", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
        body: JSON.stringify({
          label: "Test key",
          roles: [],
          scopes: [],
          tenantAuthority: { kind: "trusted-server" },
          expiresInDays: 7,
        }),
      }),
    );
    expect(response.status).toBe(201);
    const { expiresAt } = mocks.createGatewayCredential.mock.calls[0]![0] as { expiresAt: Date };
    const days = (expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
  });

  it("rejects invalid permissions without issuing a credential", async () => {
    const response = await POST(
      new Request("https://cloud.hypequery.com/api/gateway-credentials", {
        method: "POST",
        body: JSON.stringify({
          label: "Backend",
          roles: ["not valid"],
          scopes: [],
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.createGatewayCredential).not.toHaveBeenCalled();
  });
});
