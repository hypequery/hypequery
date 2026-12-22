import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readEmbedPermissionSet: vi.fn(),
  updateEmbedPermissionSet: vi.fn(),
  deleteEmbedPermissionSet: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-access/store", () => ({
  readEmbedPermissionSet: mocks.readEmbedPermissionSet,
  updateEmbedPermissionSet: mocks.updateEmbedPermissionSet,
  deleteEmbedPermissionSet: mocks.deleteEmbedPermissionSet,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { DELETE, GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/permission-sets/x";
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const item = { params: Promise.resolve({ permissionSetId: ID }) };
const update = {
  label: "Shipper",
  datasets: { shipments: { dimensions: "*", measures: "*" } },
  expectedRevision: 2,
};

describe("embed permission set item route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "owner" },
      organization: { id: "org-1" },
      session: { user: { id: "user-1" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
  });

  it("reports a save over someone else's change as a conflict", async () => {
    mocks.updateEmbedPermissionSet.mockResolvedValue("stale");
    const response = await PUT(
      new Request(URL, { method: "PUT", body: JSON.stringify(update) }),
      item,
    );
    expect(response.status).toBe(409);
    expect(mocks.updateEmbedPermissionSet).toHaveBeenCalledWith(
      "proj-1",
      ID,
      expect.objectContaining({ expectedRevision: 2 }),
    );
  });

  it("answers 404 for a set outside the session's project", async () => {
    mocks.readEmbedPermissionSet.mockResolvedValue(null);
    mocks.updateEmbedPermissionSet.mockResolvedValue(null);
    mocks.deleteEmbedPermissionSet.mockResolvedValue(false);
    expect((await GET(new Request(URL), item)).status).toBe(404);
    expect(
      (await PUT(new Request(URL, { method: "PUT", body: JSON.stringify(update) }), item)).status,
    ).toBe(404);
    expect((await DELETE(new Request(URL, { method: "DELETE" }), item)).status).toBe(404);
  });

  it("refuses an update without the revision it was edited from", async () => {
    const unguarded = { label: update.label, datasets: update.datasets };
    const response = await PUT(
      new Request(URL, { method: "PUT", body: JSON.stringify(unguarded) }),
      item,
    );
    expect(response.status).toBe(400);
    expect(mocks.updateEmbedPermissionSet).not.toHaveBeenCalled();
  });

  it("refuses an oversized body", async () => {
    const response = await PUT(
      new Request(URL, {
        method: "PUT",
        headers: { "content-length": String(2 * 1024 * 1024) },
        body: "{}",
      }),
      item,
    );
    expect(response.status).toBe(413);
  });
});
