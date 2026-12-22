import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listEndUsers: vi.fn(),
  readEmbedTenant: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-access/end-users", () => ({ listEndUsers: mocks.listEndUsers }));
vi.mock("@/lib/embed-access/store", () => ({ readEmbedTenant: mocks.readEmbedTenant }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET } from "./route";

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const URL = `https://cloud.hypequery.com/api/embed/tenants/${ID}/users`;
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const params = (tenantId: string) => ({ params: Promise.resolve({ tenantId }) });
const USERS = [{ subject: "alice", chats: 2 }];

describe("a customer's users route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    // A browser's same-origin GET carries no Origin header: a read mustn't depend on it.
    mocks.isSameOriginRequest.mockReturnValue(false);
    mocks.readEmbedTenant.mockResolvedValue({ id: ID, tenantKey: "northwind" });
    mocks.listEndUsers.mockResolvedValue(USERS);
  });

  it("lists the customer's users in the session's project, by its customer ID", async () => {
    const response = await GET(new Request(URL), params(ID));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ users: USERS });
    expect(mocks.readEmbedTenant).toHaveBeenCalledWith("proj-1", ID);
    expect(mocks.listEndUsers).toHaveBeenCalledWith("proj-1", "northwind");
  });

  it("needs embed:manage: Developers don't see who a customer's users are", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await GET(new Request(URL), params(ID))).status).toBe(403);
    expect(mocks.listEndUsers).not.toHaveBeenCalled();
  });

  it("answers 404 for a customer that isn't in the project, or an id that isn't one", async () => {
    mocks.readEmbedTenant.mockResolvedValue(null);
    expect((await GET(new Request(URL), params(ID))).status).toBe(404);
    expect((await GET(new Request(URL), params("not-a-uuid"))).status).toBe(404);
    expect(mocks.listEndUsers).not.toHaveBeenCalled();
  });
});
