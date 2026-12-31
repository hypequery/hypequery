import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readCustomerAccess: vi.fn(),
  saveCustomerAccessMode: vi.fn(),
  readActiveDeploymentContract: vi.fn(),
  createGatewayCredential: vi.fn(),
  revokeGatewayCredential: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/customer-access/store", () => ({
  readCustomerAccess: mocks.readCustomerAccess,
  saveCustomerAccessMode: mocks.saveCustomerAccessMode,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readActiveDeploymentContract,
}));
vi.mock("@/lib/gateway-credentials/store", () => ({
  createGatewayCredential: mocks.createGatewayCredential,
  revokeGatewayCredential: mocks.revokeGatewayCredential,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/access";
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));
const recorded = { mode: null, completedAt: null, completedByUserId: null, credential: null };

describe("customer access route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "admin" },
      organization: { id: "org-1" },
      session: { user: { id: "user-1" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "proj-1", endpointSlug: "acme-prod" },
      target: { project: "acme", environment: "production" },
    });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.readCustomerAccess.mockResolvedValue(recorded);
    mocks.readActiveDeploymentContract.mockResolvedValue(undefined);
    mocks.createGatewayCredential.mockResolvedValue({ id: "key-1", token: "hqgw_v1_secret" });
    mocks.revokeGatewayCredential.mockResolvedValue(true);
  });

  it("reads the mode, the customer origin, and nothing live before a release", async () => {
    const response = await GET(new Request(URL));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      access: { mode: null, completedAt: null, credential: null },
      release: null,
      customerOrigin: "https://acme-prod.hypequery.app",
      dataset: null,
      keyPolicy: null,
    });
  });

  it("names a customer-scoped dataset from the live release for the snippets", async () => {
    mocks.readActiveDeploymentContract.mockResolvedValue({
      releaseIdentity: "rel-1",
      deployment: {
        datasets: [
          {
            name: "orders",
            tenant: { kind: "required", field: "tenant_id" },
            dimensions: [{ name: "status" }],
            measures: [],
            endpoint: {
              path: "/q/orders",
              access: { kind: "authenticated", roles: ["analyst"], scopes: [] },
              tenant: { kind: "not-required" },
            },
          },
        ],
      },
    });
    const body = await (await GET(new Request(URL))).json();
    expect(body.release).toBe("rel-1");
    expect(body.dataset).toEqual({
      name: "orders",
      path: "/q/orders",
      body: { dimensions: ["status"], limit: 100 },
    });
    // The roles and scopes the step offers when it creates a key.
    expect(body.keyPolicy).toMatchObject({ roles: ["analyst"], scopes: [] });
  });

  it("still accepts the old internal-only skip, by whom", async () => {
    mocks.readCustomerAccess.mockResolvedValue({ ...recorded, mode: null });
    const response = await put({ mode: "internal" });
    expect(response.status).toBe(200);
    expect(mocks.saveCustomerAccessMode).toHaveBeenCalledWith("proj-1", {
      mode: "internal",
      userId: "user-1",
    });
    expect(mocks.createGatewayCredential).not.toHaveBeenCalled();
    expect((await response.json()).token).toBeUndefined();
  });

  it("creates the mode's key for any customer and returns its token once", async () => {
    const response = await put({ mode: "minted", key: { roles: ["viewer"], scopes: [] } });
    expect(response.status).toBe(200);
    expect(mocks.createGatewayCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "proj-1",
        roles: ["viewer"],
        tenantAuthority: { kind: "trusted-server" },
      }),
    );
    expect(mocks.saveCustomerAccessMode).toHaveBeenCalledWith("proj-1", {
      mode: "minted",
      userId: "user-1",
      credentialId: "key-1",
    });
    expect((await response.json()).token).toBe("hqgw_v1_secret");
  });

  it("revokes a key it created when the mode can't be saved", async () => {
    mocks.saveCustomerAccessMode.mockRejectedValue(new Error("db down"));
    expect((await put({ mode: "backend", key: { roles: [], scopes: [] } })).status).toBe(500);
    expect(mocks.revokeGatewayCredential).toHaveBeenCalledWith("proj-1", "key-1", {
      actor: expect.objectContaining({ type: "user" }),
    });
  });

  it("refuses a key for modes that don't use one, and unknown modes", async () => {
    expect((await put({ mode: "jwt", key: { roles: [], scopes: [] } })).status).toBe(400);
    expect((await put({ mode: "anyone" })).status).toBe(400);
    expect(mocks.saveCustomerAccessMode).not.toHaveBeenCalled();
  });

  it("needs a same-origin request from someone who can issue credentials", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await put({ mode: "internal" })).status).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "org-1" },
      session: { user: { id: "user-2" } },
    });
    expect((await put({ mode: "internal" })).status).toBe(403);
    // Developers can still read it.
    expect((await GET(new Request(URL))).status).toBe(200);
    expect(mocks.saveCustomerAccessMode).not.toHaveBeenCalled();
  });
});
