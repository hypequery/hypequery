import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readEmbedSettings: vi.fn(),
  saveAllowedOrigins: vi.fn(),
  clear: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-settings/store", () => ({
  readEmbedSettings: mocks.readEmbedSettings,
  saveAllowedOrigins: mocks.saveAllowedOrigins,
}));
vi.mock("@/lib/embed-settings/allowed-origins", () => ({ allowedOrigins: { clear: mocks.clear } }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/settings";
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));

describe("embed settings routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.readEmbedSettings.mockResolvedValue({ allowedOrigins: [], revision: 0, updatedAt: null });
    mocks.saveAllowedOrigins.mockImplementation(async (_env, origins) => ({
      allowedOrigins: origins,
      revision: 1,
      updatedAt: new Date(),
    }));
  });

  it("reads the project's settings", async () => {
    const response = await GET(new Request(URL));
    expect((await response.json()).settings.revision).toBe(0);
    expect(mocks.readEmbedSettings).toHaveBeenCalledWith("proj-1");
  });

  it("saves canonical origins and clears this instance's cache", async () => {
    const response = await put({
      allowedOrigins: ["HTTPS://App.Acme.com/", "https://*.acme.io", "https://app.acme.com"],
      expectedRevision: 0,
    });
    expect(response.status).toBe(200);
    expect(mocks.saveAllowedOrigins).toHaveBeenCalledWith(
      "proj-1",
      ["https://app.acme.com", "https://*.acme.io"],
      0,
      undefined,
    );
    expect(mocks.clear).toHaveBeenCalled();
  });

  it("sets whether unknown customers register on first use", async () => {
    const listed = await put({
      allowedOrigins: [],
      expectedRevision: 1,
      tenantRegistration: "listed",
    });
    expect(listed.status).toBe(200);
    expect(mocks.saveAllowedOrigins).toHaveBeenLastCalledWith("proj-1", [], 1, "listed");
    const invalid = await put({
      allowedOrigins: [],
      expectedRevision: 1,
      tenantRegistration: "open",
    });
    expect(invalid.status).toBe(400);
  });

  it("names entries that aren't origins, and refuses stale saves", async () => {
    const invalid = await put({ allowedOrigins: ["http://app.acme.com"], expectedRevision: 0 });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).invalid).toEqual(["http://app.acme.com"]);
    mocks.saveAllowedOrigins.mockResolvedValueOnce("stale");
    expect((await put({ allowedOrigins: [], expectedRevision: 3 })).status).toBe(409);
    expect((await put({ allowedOrigins: [] })).status).toBe(400);
  });

  it("needs embed:manage and a same-origin request to change them", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await put({ allowedOrigins: [], expectedRevision: 0 })).status).toBe(403);
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await put({ allowedOrigins: [], expectedRevision: 0 })).status).toBe(403);
    expect(mocks.saveAllowedOrigins).not.toHaveBeenCalled();
  });
});
