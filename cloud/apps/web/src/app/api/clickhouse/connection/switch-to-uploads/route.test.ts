import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClickHouseConnection: vi.fn(),
  deleteCustomerConnection: vi.fn(),
  recordAuditEvent: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  uploadAvailability: vi.fn(),
}));
vi.mock("@/lib/uploads/availability", () => ({ uploadAvailability: mocks.uploadAvailability }));
vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ refreshUndraftedSchemas: vi.fn() }));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
  deleteCustomerConnection: mocks.deleteCustomerConnection,
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
  testClickHouseConnection: vi.fn(),
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { POST } from "./route";

const switchToUploads = () =>
  POST(
    new Request("https://cloud.hypequery.com/api/clickhouse/connection/switch-to-uploads", {
      method: "POST",
    }),
  );
const as = (role: string) =>
  mocks.getOrganizationRequestContext.mockResolvedValue({
    organization: { id: "org" },
    membership: { role },
    session: { user: { id: "user", email: "owner@example.com" } },
  });

describe("switching from one's own ClickHouse to uploaded files (decision 0023)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    as("owner");
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project", slug: "p", currentRevision: null },
    });
    mocks.getClickHouseConnection.mockResolvedValue({ host: "ch.example", origin: "customer" });
    mocks.uploadAvailability.mockResolvedValue({ region: null, limits: {} });
  });

  it("removes the connection, so the first file provisions the store, and audits it", async () => {
    const response = await switchToUploads();
    expect(response.status).toBe(200);
    expect(mocks.deleteCustomerConnection).toHaveBeenCalledWith("project");
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "connection.switched",
        metadata: expect.objectContaining({ from: "customer", to: "upload" }),
      }),
    );
  });

  it("is for Owners and Admins only", async () => {
    as("member");
    expect((await switchToUploads()).status).toBe(403);
    expect(mocks.deleteCustomerConnection).not.toHaveBeenCalled();
  });

  it("keeps the connection when uploads aren't available, e.g. no store is configured", async () => {
    mocks.uploadAvailability.mockResolvedValue(null);
    expect((await switchToUploads()).status).toBe(409);
    expect(mocks.uploadAvailability).toHaveBeenCalledWith();
    expect(mocks.deleteCustomerConnection).not.toHaveBeenCalled();
  });

  it("refuses while a live release reads the ClickHouse", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project", slug: "p", currentRevision: "r1" },
    });
    expect((await switchToUploads()).status).toBe(409);
    expect(mocks.deleteCustomerConnection).not.toHaveBeenCalled();
  });
});
