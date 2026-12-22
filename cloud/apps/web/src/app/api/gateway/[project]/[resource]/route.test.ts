import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  current: vi.fn(),
  getSession: vi.fn(),
  hasClickHouseConnection: vi.fn(),
  isExecutionPoolConfigured: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
  createCloudGatewayRegistry: vi.fn(),
}));

vi.mock("@/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  hasClickHouseConnection: mocks.hasClickHouseConnection,
}));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/endpoints/gateway-contract", () => ({
  createCloudGatewayMeta: vi.fn(),
  createCloudGatewayRegistry: mocks.createCloudGatewayRegistry,
}));
vi.mock("@/lib/execution/executor-destination", () => ({
  isExecutionPoolConfigured: mocks.isExecutionPoolConfigured,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.current,
}));
import { GET } from "./route";

const request = new Request("https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/meta");
const context = {
  params: Promise.resolve({
    project: "acme:analytics",
    resource: "meta",
  }),
};

describe("Gateway route", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
    });
    mocks.isExecutionPoolConfigured.mockReturnValue(true);
  });

  it("reports active-contract read failures separately", async () => {
    mocks.current.mockRejectedValue(new Error("contract read failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(request, context);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "HQ_CLOUD_RUNTIME_UNAVAILABLE",
        message: "The active deployment could not be prepared.",
      },
    });
    expect(mocks.hasClickHouseConnection).not.toHaveBeenCalled();
  });

  it("reports ClickHouse status lookup failures separately", async () => {
    mocks.current.mockResolvedValue(undefined);
    mocks.hasClickHouseConnection.mockRejectedValue(new Error("status failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET(request, context);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "HQ_CLOUD_CLICKHOUSE_STATUS_UNAVAILABLE",
        message: "The ClickHouse connection status could not be read.",
      },
    });
  });

  it("advertises dataset execution only when the pool and connection are configured", async () => {
    mocks.current.mockResolvedValue({ deployment: { datasets: [], queries: [] } });
    mocks.createCloudGatewayRegistry.mockReturnValue({ endpoints: [], total: 0 });
    mocks.hasClickHouseConnection.mockResolvedValue(false);
    const registryContext = {
      params: Promise.resolve({
        project: "acme:analytics",
        resource: "registry",
      }),
    };

    await GET(request, registryContext);
    expect(mocks.createCloudGatewayRegistry).toHaveBeenLastCalledWith(
      expect.objectContaining({ executionAvailable: false }),
    );

    mocks.hasClickHouseConnection.mockResolvedValue(true);
    await GET(request, registryContext);
    expect(mocks.createCloudGatewayRegistry).toHaveBeenLastCalledWith(
      expect.objectContaining({ executionAvailable: true }),
    );
  });
});
