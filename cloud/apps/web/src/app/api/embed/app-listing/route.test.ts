import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
}));

vi.mock("@/lib/customer-app/listing-store", () => ({
  readCustomerAppListing: mocks.read,
  saveCustomerAppListing: mocks.save,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/app-listing";
const input = { enabled: true, displayName: "Acme", discoveryDomains: [], expectedRevision: 0 };
const put = () => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(input) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getOrganizationRequestContext.mockResolvedValue({
    membership: { role: "admin" },
    organization: { id: "org-1" },
    session: { user: { id: "user-1" } },
  });
  mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
});

describe("customer app listing route", () => {
  it("reads an unsaved listing as unlisted, and saves one", async () => {
    mocks.read.mockResolvedValue(null);
    expect(await (await GET(new Request(URL))).json()).toMatchObject({
      listing: { enabled: false, revision: 0 },
    });
    mocks.save.mockResolvedValue({ status: "saved", listing: { ...input, revision: 1 } });
    expect((await put()).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("proj-1", input, "user-1");
  });

  it("answers a storage failure in JSON, as the other settings do", async () => {
    mocks.read.mockRejectedValue(new Error("connection refused"));
    mocks.save.mockRejectedValue(new Error("connection refused"));
    for (const response of [await GET(new Request(URL)), await put()]) {
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body.error).toMatch(/^Could not/);
      expect(JSON.stringify(body)).not.toContain("connection refused");
    }
  });
});
