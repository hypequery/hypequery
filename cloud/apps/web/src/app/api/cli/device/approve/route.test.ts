import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approveDeviceAuthorization: vi.fn(),
  denyDeviceAuthorization: vi.fn(),
  findPendingDeviceAuthorization: vi.fn(),
  findOrganizationProject: vi.fn(),
  findProjectBySlug: vi.fn(),
  consumeDeviceLookup: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/cli-auth/device-store", () => ({
  approveDeviceAuthorization: mocks.approveDeviceAuthorization,
  denyDeviceAuthorization: mocks.denyDeviceAuthorization,
  findPendingDeviceAuthorization: mocks.findPendingDeviceAuthorization,
  findOrganizationProject: mocks.findOrganizationProject,
}));
vi.mock("@/lib/management-tokens/store", () => ({
  findProjectBySlug: mocks.findProjectBySlug,
}));
vi.mock("@/lib/cli-auth/device-rate-limit", () => ({
  consumeDeviceLookup: mocks.consumeDeviceLookup,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));

import { POST } from "./route";

function decide(body: Record<string, unknown>) {
  return POST(
    new Request("https://cloud.hypequery.com/api/cli/device/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://cloud.hypequery.com" },
      body: JSON.stringify({ organizationId: "org-1", ...body }),
    }),
  );
}

const pending = {
  id: "device-1",
  requestedProject: null,
  requestedCapabilities: null,
  expiresAt: new Date(Date.now() + 60_000),
};

describe("device approval route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-1" } },
      organization: { id: "org-1" },
      membership: { role: "member" },
    });
    mocks.consumeDeviceLookup.mockResolvedValue({ allowed: true });
    mocks.findPendingDeviceAuthorization.mockResolvedValue(pending);
    mocks.approveDeviceAuthorization.mockResolvedValue(true);
    mocks.denyDeviceAuthorization.mockResolvedValue(true);
    mocks.findOrganizationProject.mockResolvedValue({ id: "project-1", slug: "analytics" });
    mocks.findProjectBySlug.mockResolvedValue({ id: "project-2", slug: "billing" });
  });

  it("approves a typed code for the signed-in member and the project they picked", async () => {
    const response = await decide({
      userCode: "bcdf ghjk",
      decision: "approve",
      projectId: "project-1",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "approved" });
    expect(mocks.findPendingDeviceAuthorization).toHaveBeenCalledWith({ userCode: "BCDFGHJK" });
    expect(mocks.approveDeviceAuthorization).toHaveBeenCalledWith({
      userCode: "BCDFGHJK",
      userId: "user-1",
      organizationId: "org-1",
      projectId: "project-1",
      projectLimited: false,
    });
  });

  it("uses the CLI's project limit, not the page's pick", async () => {
    mocks.findPendingDeviceAuthorization.mockResolvedValue({
      ...pending,
      requestedProject: "billing",
    });
    await decide({ userCode: "BCDF-GHJK", decision: "approve", projectId: "project-1" });
    expect(mocks.findProjectBySlug).toHaveBeenCalledWith("org-1", "billing");
    expect(mocks.approveDeviceAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-2", projectLimited: true }),
    );
  });

  it("refuses a cap above the member's role", async () => {
    mocks.findPendingDeviceAuthorization.mockResolvedValue({
      ...pending,
      requestedCapabilities: ["credentials:manage"],
    });
    const response = await decide({ userCode: "BCDF-GHJK", decision: "approve" });
    expect(response.status).toBe(403);
    expect(mocks.approveDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("refuses when the member's organisation is no longer the one the page showed", async () => {
    const response = await decide({
      userCode: "BCDF-GHJK",
      decision: "approve",
      organizationId: "org-2",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: expect.stringContaining("organisation") });

    // Required: a page that doesn't say which organisation it showed is refused.
    const missing = await decide({
      userCode: "BCDF-GHJK",
      decision: "approve",
      organizationId: undefined,
    });
    expect(missing.status).toBe(400);
    expect(mocks.consumeDeviceLookup).not.toHaveBeenCalled();
    expect(mocks.approveDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("denies a code", async () => {
    const response = await decide({ userCode: "BCDF-GHJK", decision: "deny" });
    expect(await response.json()).toEqual({ status: "denied" });
    expect(mocks.denyDeviceAuthorization).toHaveBeenCalledWith({ userCode: "BCDFGHJK" });
    expect(mocks.approveDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("says a used or expired code can't be approved", async () => {
    mocks.findPendingDeviceAuthorization.mockResolvedValue(null);
    expect((await decide({ userCode: "BCDF-GHJK", decision: "approve" })).status).toBe(404);
    mocks.findPendingDeviceAuthorization.mockResolvedValue(pending);
    mocks.approveDeviceAuthorization.mockResolvedValue(false);
    expect((await decide({ userCode: "BCDF-GHJK", decision: "approve" })).status).toBe(404);
  });

  it("rate-limits lookups per member before reading the code", async () => {
    mocks.consumeDeviceLookup.mockResolvedValue({ allowed: false, retryAfterSeconds: 6 });
    const response = await decide({ userCode: "BCDF-GHJK", decision: "approve" });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("6");
    expect(mocks.consumeDeviceLookup).toHaveBeenCalledWith("user-1");
    expect(mocks.findPendingDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin request, no session, a role that can't sign in, or a bad code", async () => {
    mocks.isSameOriginRequest.mockReturnValueOnce(false);
    expect((await decide({ userCode: "BCDF-GHJK", decision: "approve" })).status).toBe(403);

    mocks.getOrganizationRequestContext.mockResolvedValueOnce(null);
    expect((await decide({ userCode: "BCDF-GHJK", decision: "approve" })).status).toBe(401);

    mocks.getOrganizationRequestContext.mockResolvedValueOnce({
      session: { user: { id: "user-1" } },
      organization: { id: "org-1" },
      membership: { role: "analyst" },
    });
    expect((await decide({ userCode: "BCDF-GHJK", decision: "approve" })).status).toBe(403);

    expect((await decide({ userCode: "AEIO-UAEI", decision: "approve" })).status).toBe(400);
    expect(mocks.findPendingDeviceAuthorization).not.toHaveBeenCalled();
  });
});
