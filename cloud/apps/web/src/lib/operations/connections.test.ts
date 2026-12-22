import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readProjectConnection: vi.fn(),
  saveProjectConnection: vi.fn(),
  testProjectConnection: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/project-connection/connection-service", () => mocks);
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({ status: "found", target }),
}));

import type { OperationDefinition } from "./define";
import { OperationError, errorEnvelope } from "./errors";
import { connectionsGet, connectionsSave, connectionsTest } from "./connections";
import { runOperation } from "./run";

const target = {
  project: {
    id: "project-id",
    name: "Analytics",
    slug: "analytics",
    protocolName: "acme:analytics",
    endpointSlug: "acme-analytics",
    currentRevision: null,
  },
  target: { project: "acme:analytics", environment: "production" },
};
const actor = (role: string) => ({
  userId: "user-id",
  organizationId: "organization-id",
  organizationSlug: "acme",
  role,
  via: "bearer" as const,
});
const run = (operation: unknown, raw: Record<string, unknown>, role = "admin") =>
  runOperation(operation as OperationDefinition, actor(role), raw, {
    requestId: "req_test",
    origin: "https://cloud.hypequery.com",
  });
const refused = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return errorEnvelope(error, "req_test").error;
    throw error;
  }
};

const details = {
  host: "https://abc.clickhouse.cloud:8443",
  database: "analytics",
  username: "hq_reader",
  password: "secret",
};

describe("connection operations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns when the connection was verified as an ISO timestamp", async () => {
    const connection = {
      host: details.host,
      database: details.database,
      username: details.username,
      verifiedAt: new Date("2026-11-18T09:30:00.000Z"),
    };
    mocks.readProjectConnection.mockResolvedValue(connection);
    mocks.saveProjectConnection.mockResolvedValue({ status: "saved", connection });

    await expect(run(connectionsGet, { project: "analytics" })).resolves.toEqual({
      connection: { ...connection, verifiedAt: "2026-11-18T09:30:00.000Z" },
    });
    await expect(run(connectionsSave, { project: "analytics", ...details })).resolves.toEqual({
      connection: { ...connection, verifiedAt: "2026-11-18T09:30:00.000Z" },
    });
  });

  it("turns a rejected password into CONNECTION_AUTH_FAILED with the next step", async () => {
    mocks.testProjectConnection.mockResolvedValue({
      status: "failed",
      error: Object.assign(new Error("ClickHouse rejected the password for user hq_reader."), {
        kind: "access",
      }),
    });

    expect(await refused(run(connectionsTest, { project: "analytics" }))).toMatchObject({
      code: "CONNECTION_AUTH_FAILED",
      message: "ClickHouse rejected the password for user hq_reader.",
      hint: expect.stringContaining("connections.save"),
      docsUrl: "https://hypequery.com/docs/errors/connection-auth-failed",
      correctable: true,
    });
  });

  it("says when there's no connection to test, and when ClickHouse can't be reached", async () => {
    mocks.testProjectConnection.mockResolvedValueOnce({ status: "not-saved" });
    expect((await refused(run(connectionsTest, { project: "analytics" })))?.code).toBe(
      "CONNECTION_NOT_SAVED",
    );

    mocks.testProjectConnection.mockResolvedValueOnce({
      status: "failed",
      error: Object.assign(new Error("Could not resolve the ClickHouse host."), {
        kind: "connection",
      }),
    });
    expect(await refused(run(connectionsTest, { project: "analytics" }))).toMatchObject({
      code: "CONNECTION_UNREACHABLE",
      retryable: true,
    });
  });

  it("saves as the member, without passing the project slug on as a connection field", async () => {
    mocks.saveProjectConnection.mockResolvedValue({
      status: "saved",
      connection: { host: details.host, database: "analytics", username: "hq_reader" },
    });

    await expect(run(connectionsSave, { project: "analytics", ...details })).resolves.toEqual({
      connection: { host: details.host, database: "analytics", username: "hq_reader" },
    });
    expect(mocks.saveProjectConnection).toHaveBeenCalledWith(
      { organizationId: "organization-id", userId: "user-id", target },
      details,
    );
  });

  it("keeps saving to roles that manage the connection", async () => {
    expect(
      (await refused(run(connectionsSave, { project: "analytics", ...details }, "member")))?.code,
    ).toBe("FORBIDDEN");
  });

  it("names the locked default database", async () => {
    mocks.saveProjectConnection.mockResolvedValue({
      status: "default-database-locked",
      message: "The default database can't change while a release is live.",
    });
    expect((await refused(run(connectionsSave, { project: "analytics", ...details })))?.code).toBe(
      "CONNECTION_DATABASE_LOCKED",
    );
  });
});
