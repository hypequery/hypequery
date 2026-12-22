import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readAllCustomersNote: vi.fn(),
  listTenantIdsWithNotes: vi.fn(),
  writeAllCustomersNote: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/customer-context/store", () => ({
  readAllCustomersNote: mocks.readAllCustomersNote,
  listTenantIdsWithNotes: mocks.listTenantIdsWithNotes,
  writeAllCustomersNote: mocks.writeAllCustomersNote,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/context";
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});

describe("all-customers note route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.readAllCustomersNote.mockResolvedValue("hello");
    mocks.listTenantIdsWithNotes.mockResolvedValue(["tenant-1"]);
  });

  it("reads the project's note and which customers have one", async () => {
    const response = await GET(new Request(URL));
    expect(await response.json()).toEqual({ note: "hello", tenantsWithNotes: ["tenant-1"] });
    expect(mocks.readAllCustomersNote).toHaveBeenCalledWith("proj-1");
  });

  it("saves the sanitised note, and clears it when empty", async () => {
    expect((await put({ note: "  Net of tax.\u0000 " })).status).toBe(200);
    expect(mocks.writeAllCustomersNote).toHaveBeenCalledWith("proj-1", "Net of tax.");
    await put({ note: "   " });
    expect(mocks.writeAllCustomersNote).toHaveBeenLastCalledWith("proj-1", null);
  });

  it("refuses an over-long or non-text note without writing", async () => {
    expect((await put({ note: "x".repeat(2049) })).status).toBe(400);
    expect((await put({ note: 5 })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect(mocks.writeAllCustomersNote).not.toHaveBeenCalled();
  });

  it("lets a Developer (embed:view) read but not write", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await GET(new Request(URL))).status).toBe(200);
    expect((await put({ note: "x" })).status).toBe(403);
    expect(mocks.writeAllCustomersNote).not.toHaveBeenCalled();
  });

  it("lets only members with embed:manage write", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("viewer"));
    expect((await put({ note: "x" })).status).toBe(403);
    expect(mocks.writeAllCustomersNote).not.toHaveBeenCalled();
  });
});
