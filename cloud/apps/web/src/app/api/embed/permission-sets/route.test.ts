import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createEmbedPermissionSet: vi.fn(),
  listEmbedPermissionSets: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-access/store", () => ({
  EmbedAccessConflictError: class extends Error {},
  createEmbedPermissionSet: mocks.createEmbedPermissionSet,
  listEmbedPermissionSets: mocks.listEmbedPermissionSets,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, POST } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/permission-sets";
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const body = {
  name: "shipper",
  label: "Shipper",
  datasets: { shipments: { dimensions: "*", measures: "*" } },
};

describe("embed permission sets route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.listEmbedPermissionSets.mockResolvedValue([]);
    mocks.createEmbedPermissionSet.mockImplementation(async (_env, input) => ({
      id: "ps-1",
      ...input,
    }));
  });

  it.each([
    ["owner", 200],
    ["admin", 200],
    ["member", 200],
    ["analyst", 403],
  ])("lets %s read → %s", async (role, status) => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as(role));
    const response = await GET(new Request(URL));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["owner", 201],
    ["admin", 201],
    ["member", 403],
    ["analyst", 403],
  ])("lets %s create → %s", async (role, status) => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as(role));
    const response = await POST(new Request(URL, { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(status);
    if (status === 201)
      expect(mocks.createEmbedPermissionSet).toHaveBeenCalledWith(
        "proj-1",
        expect.objectContaining(body),
      );
    else expect(mocks.createEmbedPermissionSet).not.toHaveBeenCalled();
  });

  it("refuses a cross-site change before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    const response = await POST(new Request(URL, { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("refuses an invalid permission set", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("owner"));
    const response = await POST(
      new Request(URL, { method: "POST", body: JSON.stringify({ ...body, name: "Bad Name" }) }),
    );
    expect(response.status).toBe(400);
  });
});
