import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  proveCustomerAccess: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/customer-access/prove", () => ({ proveCustomerAccess: mocks.proveCustomerAccess }));
vi.mock("@/lib/customer-gateway/prove-dependencies", () => ({ proveDependencies: () => ({}) }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { POST } from "./route";

const URL = "https://cloud.hypequery.com/api/onboarding/access/prove";
const post = (body: unknown) =>
  POST(new Request(URL, { method: "POST", body: JSON.stringify(body) }));

describe("Prove it route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "owner" },
      organization: { id: "org-1" },
      session: { user: { id: "user-1" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "proj-1", endpointSlug: "acme-prod" },
      target: { project: "acme", environment: "production" },
    });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.proveCustomerAccess.mockResolvedValue({ ok: true, rowCount: 3 });
  });

  it("proves as the chosen customer from the chosen origin, on this project", async () => {
    const response = await post({ tenantId: " northwind ", origin: "http://localhost:3000/app" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: { ok: true, rowCount: 3 } });
    const [input, context] = mocks.proveCustomerAccess.mock.calls[0]!;
    expect(input).toEqual({
      tenantId: "northwind",
      origin: "http://localhost:3000",
      permissionSetId: null,
      sampleToken: null,
    });
    expect(context).toMatchObject({
      projectId: "proj-1",
      endpointSlug: "acme-prod",
      customerOrigin: "https://acme-prod.hypequery.app",
      target: { project: "acme", environment: "production" },
    });
  });

  it("refuses cross-origin requests and members who can't issue credentials", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await post({ tenantId: "northwind" })).status).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "org-1" },
      session: { user: { id: "user-2" } },
    });
    expect((await post({ tenantId: "northwind" })).status).toBe(403);
    expect(mocks.proveCustomerAccess).not.toHaveBeenCalled();
  });

  it("refuses an unexpected body", async () => {
    expect((await post({ tenantId: "northwind", token: "x" })).status).toBe(400);
    expect((await post({ origin: "not a url" })).status).toBe(400);
  });

  it("answers 500 without details when the check throws", async () => {
    mocks.proveCustomerAccess.mockRejectedValue(new Error("secret detail"));
    const response = await post({ tenantId: "northwind" });
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret detail");
  });
});
