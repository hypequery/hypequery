import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getClickHouseConnection: vi.fn(),
  saveClickHouseConnection: vi.fn(),
  testClickHouseConnection: vi.fn(),
  recordOnboardingEvent: vi.fn(),
  refreshUndraftedSchemas: vi.fn(),
  recordAuditEvent: vi.fn(),
}));

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("../clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
  saveClickHouseConnection: mocks.saveClickHouseConnection,
}));
vi.mock("../clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class ClickHouseConnectionError extends Error {},
  testClickHouseConnection: mocks.testClickHouseConnection,
}));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: mocks.recordOnboardingEvent }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  refreshUndraftedSchemas: mocks.refreshUndraftedSchemas,
}));

import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { saveProjectConnection } from "./connection-service";
import { ClickHouseConnectionError } from "../clickhouse/test-connection";

function target(currentRevision: string | null): ProvisionedDeploymentTarget {
  return {
    project: {
      id: "project-id",
      name: "Analytics",
      slug: "analytics",
      protocolName: "acme:analytics",
      endpointSlug: "acme-analytics",
      currentRevision,
    },
    target: { project: "acme:analytics", environment: "production" },
  };
}

const input = {
  host: "https://abc.clickhouse.cloud:8443",
  database: "analytics",
  username: "hq_reader",
  password: "secret",
};
const scope = (revision: string | null) => ({
  organizationId: "organization-id",
  userId: "user-id",
  target: target(revision),
});

describe("saveProjectConnection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.refreshUndraftedSchemas.mockResolvedValue(0);
    mocks.saveClickHouseConnection.mockResolvedValue({ ...input, password: undefined });
  });

  it("tests, saves, records onboarding and refreshes undrafted schemas", async () => {
    const outcome = await saveProjectConnection(scope(null), input);

    expect(outcome.status).toBe("saved");
    expect(mocks.testClickHouseConnection).toHaveBeenCalledWith(input);
    expect(mocks.saveClickHouseConnection).toHaveBeenCalledWith(
      "organization-id",
      "project-id",
      input,
    );
    expect(mocks.recordOnboardingEvent).toHaveBeenCalledWith("organization-id", {
      step: "clickhouse",
      event: "completed",
    });
    expect(mocks.refreshUndraftedSchemas).toHaveBeenCalledWith(target(null), "user-id");
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "connection.saved",
        projectId: "project-id",
        actor: { type: "user", userId: "user-id" },
        metadata: {
          host: input.host,
          database: "analytics",
          databases: ["analytics"],
          username: "hq_reader",
        },
      }),
    );
  });

  it("refuses a changed default database while a release is live", async () => {
    mocks.getClickHouseConnection.mockResolvedValue({ database: "events" });

    const outcome = await saveProjectConnection(scope("a".repeat(64)), input);

    expect(outcome).toEqual({
      status: "default-database-locked",
      message: expect.stringContaining("its datasets read events"),
    });
    expect(mocks.testClickHouseConnection).not.toHaveBeenCalled();
    expect(mocks.saveClickHouseConnection).not.toHaveBeenCalled();
  });

  it("reports a connection ClickHouse refuses without saving it", async () => {
    mocks.testClickHouseConnection.mockRejectedValue(
      new ClickHouseConnectionError("ClickHouse rejected the password."),
    );

    const outcome = await saveProjectConnection(scope(null), input);

    expect(outcome).toEqual({
      status: "connection-failed",
      message: "ClickHouse rejected the password.",
    });
    expect(mocks.saveClickHouseConnection).not.toHaveBeenCalled();
  });

  it("refuses more databases than one connection allows", async () => {
    const outcome = await saveProjectConnection(scope(null), {
      ...input,
      databases: Array.from({ length: 30 }, (_, index) => `db_${index}`),
    });

    expect(outcome.status).toBe("invalid-databases");
    expect(mocks.testClickHouseConnection).not.toHaveBeenCalled();
  });
});
