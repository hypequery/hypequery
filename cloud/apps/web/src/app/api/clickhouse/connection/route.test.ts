import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: mocks.recordOnboardingEvent }));

const mocks = vi.hoisted(() => ({
  recordOnboardingEvent: vi.fn(),
  getClickHouseConnection: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  saveClickHouseConnection: vi.fn(),
  safeParse: vi.fn(),
  testClickHouseConnection: vi.fn(),
  refreshUndraftedSchemas: vi.fn(),
}));

vi.mock("@/lib/semantic-draft/draft/store", () => ({
  refreshUndraftedSchemas: mocks.refreshUndraftedSchemas,
}));

vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
  saveClickHouseConnection: mocks.saveClickHouseConnection,
}));
vi.mock("@hypequery/onboard-engine/connection-input", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/connection-input")>()),
  clickHouseConnectionSchema: { safeParse: mocks.safeParse },
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class ClickHouseConnectionError extends Error {},
  testClickHouseConnection: mocks.testClickHouseConnection,
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { parseAccessProfile } from "@hypequery/onboard-engine/access-profile";
import { POST } from "./route";

describe("saving a ClickHouse connection", () => {
  const input = {
    host: "https://example.clickhouse.cloud:8443",
    database: "analytics",
    username: "reader",
    password: "secret",
  };
  // ClickHouse 26.9's answer for a readonly = 1 user with a default profile.
  const unprotectedReadonly = parseAccessProfile("1\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!;

  function save(body: Record<string, unknown>) {
    return POST(
      new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
        method: "POST",
        headers: { origin: "https://cloud.hypequery.com", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "owner" },
      session: { user: { id: "user-id" } },
    });
    mocks.refreshUndraftedSchemas.mockResolvedValue(0);
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id" },
    });
    mocks.safeParse.mockReturnValue({ success: true, data: input });
    mocks.saveClickHouseConnection.mockResolvedValue({
      host: input.host,
      database: input.database,
      username: input.username,
      verifiedAt: new Date("2026-09-29T12:00:00.000Z"),
    });
  });

  // The connection test warns about a readonly = 1 user; saving never blocks on it.
  it.each([0, 1, 2] as const)("saves a readonly = %i user without asking", async (level) => {
    mocks.testClickHouseConnection.mockResolvedValue({ ...unprotectedReadonly, readonly: level });

    const response = await save(input);

    expect(response.status).toBe(200);
    expect(mocks.saveClickHouseConnection).toHaveBeenCalledExactlyOnceWith(
      "organization-id",
      "project-id",
      input,
    );
  });

  it("saves several databases with the default", async () => {
    const several = { ...input, databases: ["analytics", "crm"] };
    mocks.safeParse.mockReturnValue({ success: true, data: several });
    mocks.testClickHouseConnection.mockResolvedValue(unprotectedReadonly);

    const response = await save(several);

    expect(response.status).toBe(200);
    expect(mocks.saveClickHouseConnection).toHaveBeenCalledWith(
      "organization-id",
      "project-id",
      several,
    );
  });

  it("refuses a system database before testing", async () => {
    const withSystem = { ...input, databases: ["system"] };
    mocks.safeParse.mockReturnValue({ success: true, data: withSystem });

    const response = await save(withSystem);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("system database");
    expect(mocks.testClickHouseConnection).not.toHaveBeenCalled();
  });

  describe("with a live release", () => {
    beforeEach(() => {
      mocks.getDefaultDeploymentTarget.mockResolvedValue({
        project: { id: "project-id", currentRevision: "revision-1" },
      });
      mocks.testClickHouseConnection.mockResolvedValue(unprotectedReadonly);
    });

    it("refuses to change the default database", async () => {
      mocks.getClickHouseConnection.mockResolvedValue({ ...input, database: "events" });

      const response = await save(input);

      expect(response.status).toBe(409);
      expect((await response.json()).error).toContain("events");
      expect(mocks.saveClickHouseConnection).not.toHaveBeenCalled();
    });

    it("allows adding databases", async () => {
      const several = { ...input, databases: ["crm"] };
      mocks.safeParse.mockReturnValue({ success: true, data: several });
      mocks.getClickHouseConnection.mockResolvedValue({ ...input, databases: ["analytics"] });

      const response = await save(several);

      expect(response.status).toBe(200);
      expect(mocks.saveClickHouseConnection).toHaveBeenCalled();
    });
  });
});

describe("switching from uploaded files to one's own ClickHouse (decision 0023)", () => {
  const input = { host: "https://ch.example", database: "analytics", username: "r", password: "p" };
  const save = (body: Record<string, unknown>) =>
    POST(
      new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
        method: "POST",
        headers: { origin: "https://cloud.hypequery.com", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const as = (role: string) =>
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role },
      session: { user: { id: "user-id" } },
    });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    as("admin");
    mocks.refreshUndraftedSchemas.mockResolvedValue(0);
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-id" } });
    mocks.safeParse.mockReturnValue({ success: true, data: input });
    mocks.testClickHouseConnection.mockResolvedValue({});
    mocks.saveClickHouseConnection.mockResolvedValue({ ...input, origin: "customer" });
    mocks.getClickHouseConnection.mockResolvedValue({
      host: "upload-store",
      database: "up_a6bf706ecb1e4711b9ed1b66d41325a7",
      origin: "upload",
    });
  });

  it("refuses to replace uploaded files without the confirmed switch", async () => {
    const response = await save(input);
    expect(response.status).toBe(409);
    expect(mocks.saveClickHouseConnection).not.toHaveBeenCalled();
  });

  it("replaces them once confirmed, and audits the switch", async () => {
    const { recordAuditEvent } = await import("@/lib/audit/store");
    const response = await save({ ...input, switchFromUpload: true });
    expect(response.status).toBe(200);
    expect(mocks.saveClickHouseConnection).toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "connection.switched",
        metadata: { from: "upload", to: "customer" },
      }),
    );
  });

  it("is for Owners and Admins only", async () => {
    as("member");
    const response = await save({ ...input, switchFromUpload: true });
    expect(response.status).toBe(403);
    expect(mocks.saveClickHouseConnection).not.toHaveBeenCalled();
  });
});
