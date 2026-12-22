import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordAuditEvent: vi.fn(),
  recordUnboundedChecksConsent: vi.fn(),
  markUnboundedChecksAsked: vi.fn(),
  readUnboundedChecksState: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
}));

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  recordUnboundedChecksConsent: mocks.recordUnboundedChecksConsent,
  markUnboundedChecksAsked: mocks.markUnboundedChecksAsked,
  readUnboundedChecksState: mocks.readUnboundedChecksState,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, POST } from "./route";

const as = (role: string) =>
  mocks.getOrganizationRequestContext.mockResolvedValue({
    organization: { id: "org-1" },
    membership: { role },
    session: { user: { id: "user-1" } },
  });
const post = (answer: string) =>
  POST(
    new Request("https://cloud.hypequery.com/api/clickhouse/connection/unbounded-checks", {
      method: "POST",
      body: JSON.stringify({ answer }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-1" } });
});

describe("running checks without ClickHouse limits", () => {
  it("is an Owner's or Admin's choice only", async () => {
    as("member");
    const response = await post("allow");
    expect(response.status).toBe(403);
    expect(mocks.recordUnboundedChecksConsent).not.toHaveBeenCalled();
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled();
  });

  it("records who allowed it, on the connection, with an audit event", async () => {
    as("admin");
    mocks.recordUnboundedChecksConsent.mockResolvedValue({
      userId: "user-1",
      at: "t",
      identity: "host|reader|secret-1",
    });
    const response = await post("allow");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: { allowed: true, asked: true } });
    expect(mocks.recordUnboundedChecksConsent).toHaveBeenCalledWith("project-1", "user-1");
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "connection.unbounded_checks_allowed",
        projectId: "project-1",
        metadata: { identity: "host|reader|secret-1" },
      }),
    );
  });

  it("refuses an upload project, which never needs it", async () => {
    as("owner");
    mocks.recordUnboundedChecksConsent.mockResolvedValue(null);
    expect((await post("allow")).status).toBe(409);
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled();
  });

  it("stops the chat asking once declined", async () => {
    as("member");
    mocks.readUnboundedChecksState.mockResolvedValue({ allowed: false, asked: true });
    const response = await post("decline");
    expect(response.status).toBe(200);
    expect(mocks.markUnboundedChecksAsked).toHaveBeenCalledWith("project-1");
    expect(mocks.recordUnboundedChecksConsent).not.toHaveBeenCalled();
  });

  it("reads the project's state", async () => {
    as("member");
    mocks.readUnboundedChecksState.mockResolvedValue({ allowed: true, asked: true });
    const response = await GET(new Request("https://cloud.hypequery.com/x"));
    expect(await response.json()).toEqual({ state: { allowed: true, asked: true } });
  });
});
