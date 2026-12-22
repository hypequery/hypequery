import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getStoredClickHouseConnection: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  testClickHouseConnection: vi.fn(),
  checkConnectionCapabilities: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ refreshUndraftedSchemas: vi.fn() }));
vi.mock("@hypequery/onboard-engine/connection-capabilities", () => ({
  checkConnectionCapabilities: mocks.checkConnectionCapabilities,
}));

vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.getStoredClickHouseConnection,
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class ClickHouseConnectionError extends Error {},
  queryClickHouse: vi.fn(),
  testClickHouseConnection: mocks.testClickHouseConnection,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { parseAccessProfile } from "@hypequery/onboard-engine/access-profile";
import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { GET } from "./route";

const credentials = {
  host: "https://example.clickhouse.cloud:8443",
  database: "analytics",
  username: "reader",
  password: "stored-secret",
};
// ClickHouse 26.9's answer for a readonly = 1 user with a default profile.
const unprotectedReadonly = parseAccessProfile("1\tfalse\tfalse\t0\tthrow\t4\t0\t0\t0\tthrow")!;

function check() {
  return GET(new Request("https://cloud.hypequery.com/api/clickhouse/connection/access"));
}

describe("checking a saved ClickHouse connection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "member" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id", protocolName: "acme:analytics" },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.getStoredClickHouseConnection.mockResolvedValue(credentials);
  });

  it("reports what a saved readonly = 1 user leaves out", async () => {
    mocks.testClickHouseConnection.mockResolvedValue(unprotectedReadonly);

    const response = await check();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.getStoredClickHouseConnection).toHaveBeenCalledWith({
      project: "acme:analytics",
      environment: "production",
    });
    expect(mocks.testClickHouseConnection).toHaveBeenCalledWith(credentials);
    expect(body.access.readonly).toBe(1);
    expect(body.access.risks.map((risk: { id: string }) => risk.id)).toContain("cancellation");
    expect(body.access.profileFix).toMatch(/TO reader;$/);
    expect(JSON.stringify(body)).not.toContain("stored-secret");
  });

  it("reports no risks for a readonly = 2 user", async () => {
    mocks.testClickHouseConnection.mockResolvedValue({ ...unprotectedReadonly, readonly: 2 });

    const body = await (await check()).json();

    expect(body.access).toEqual({ readonly: 2, risks: [], profileFix: null, capabilities: [] });
  });

  it("checks the grant on every saved database", async () => {
    const several = { ...credentials, databases: ["analytics", "crm"] };
    mocks.getStoredClickHouseConnection.mockResolvedValue(several);
    mocks.testClickHouseConnection.mockResolvedValue({ ...unprotectedReadonly, readonly: 2 });

    await check();

    expect(mocks.checkConnectionCapabilities).toHaveBeenCalledWith(
      several,
      expect.any(Function),
      expect.any(Object),
    );
  });

  it("is 404 without a saved connection", async () => {
    mocks.getStoredClickHouseConnection.mockResolvedValue(null);

    const response = await check();

    expect(response.status).toBe(404);
    expect(mocks.testClickHouseConnection).not.toHaveBeenCalled();
  });

  it("passes on the connection test's own message when ClickHouse can't be reached", async () => {
    mocks.testClickHouseConnection.mockRejectedValue(
      new ClickHouseConnectionError("Connection timed out."),
    );

    const response = await check();

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Connection timed out." });
  });

  it("requires an organisation", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);

    const response = await check();

    expect(response.status).toBe(401);
    expect(mocks.getStoredClickHouseConnection).not.toHaveBeenCalled();
  });
});
