import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  stored: vi.fn(),
  active: vi.fn(),
  connected: vi.fn(),
  executor: vi.fn(),
  operation: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/deployments/overview", () => ({ hasDeploymentRelease: mocks.stored }));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({ hasClickHouseConnection: mocks.connected }));
vi.mock("@/lib/execution/executor-destination", () => ({
  isExecutionPoolConfigured: mocks.executor,
}));
vi.mock("@/lib/deployments/latest-operation", () => ({
  latestDeploymentOperation: mocks.operation,
}));
import { GET } from "./route";
const request = () => new Request("https://cloud.hypequery.com/api/onboarding/deployment-status");
beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ organization: { id: "org" }, membership: { role: "admin" } });
  mocks.target.mockResolvedValue({
    project: { id: "project-id" },
    target: { project: "acme:analytics", environment: "production" },
  });
  mocks.stored.mockResolvedValue(true);
  mocks.active.mockResolvedValue(undefined);
  mocks.connected.mockResolvedValue(true);
  mocks.executor.mockReturnValue(true);
  mocks.operation.mockResolvedValue(null);
});
describe("deployment readiness", () => {
  it("does not call a stored release live after activation failed", async () => {
    mocks.operation.mockResolvedValue({ status: "failed", errorMessage: "Could not activate" });
    const response = await GET(request());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      stored: true,
      deployed: false,
      status: "failed",
      queryVerified: false,
    });
  });
  it("keeps uploaded-but-inactive state distinct from published", async () => {
    expect(await (await GET(request())).json()).toMatchObject({
      status: "stored",
      deployed: false,
    });
    mocks.active.mockResolvedValue({ releaseIdentity: "verified" });
    expect(await (await GET(request())).json()).toMatchObject({
      status: "published",
      deployed: true,
      activeReleaseIdentity: "verified",
      queryVerified: false,
    });
  });
  it("reports missing execution configuration independently of activation", async () => {
    mocks.active.mockResolvedValue({ releaseIdentity: "verified" });
    mocks.connected.mockResolvedValue(false);
    expect((await (await GET(request())).json()).status).toBe("needs-connection");
    mocks.connected.mockResolvedValue(true);
    mocks.executor.mockReturnValue(false);
    expect((await (await GET(request())).json()).status).toBe("needs-executor");
  });
  it("does not expose deployment metadata without workspace authority", async () => {
    mocks.context.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.active).not.toHaveBeenCalled();
  });
});
