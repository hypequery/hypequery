import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordAuditEvent: vi.fn(),
  getClickHouseConnection: vi.fn(),
  getStoredClickHouseConnection: vi.fn(),
  saveMaxQuerySeconds: vi.fn(),
  testClickHouseConnection: vi.fn(),
  forgetConnectionMaxQuerySeconds: vi.fn(),
}));

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ refreshUndraftedSchemas: vi.fn() }));
vi.mock("../clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
  getStoredClickHouseConnection: mocks.getStoredClickHouseConnection,
  saveMaxQuerySeconds: mocks.saveMaxQuerySeconds,
}));
vi.mock("../execution/query-time-limit", () => ({
  forgetConnectionMaxQuerySeconds: mocks.forgetConnectionMaxQuerySeconds,
}));
vi.mock("../clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class ClickHouseConnectionError extends Error {},
  queryClickHouse: vi.fn(),
  testClickHouseConnection: mocks.testClickHouseConnection,
}));

import { ClickHouseConnectionError } from "../clickhouse/test-connection";
import { saveProjectQueryTime } from "./connection-service";

const scope = {
  organizationId: "org-1",
  userId: "user-1",
  target: { project: { id: "project-1", slug: "analytics" }, target: { project: "acme" } },
} as never;

/** A connection test's profile reading, at the given `max_execution_time` (0 = none). */
const profile = (maxExecutionTime: number) => ({ readonly: 2, maxExecutionTime });

describe("saving the maximum query time", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getClickHouseConnection.mockResolvedValue({ origin: "customer" });
    mocks.getStoredClickHouseConnection.mockResolvedValue({ host: "https://ch" });
    mocks.testClickHouseConnection.mockResolvedValue(profile(0));
    mocks.saveMaxQuerySeconds.mockResolvedValue({ previous: null });
  });

  it("saves it, clears this process's cached copy and audits the change", async () => {
    expect(await saveProjectQueryTime(scope, 120)).toEqual({
      status: "saved",
      maxQuerySeconds: 120,
    });
    expect(mocks.saveMaxQuerySeconds).toHaveBeenCalledWith("project-1", 120);
    expect(mocks.forgetConnectionMaxQuerySeconds).toHaveBeenCalledWith("project-1");
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "connection.query_time_changed",
        metadata: { from: "default", to: 120 },
      }),
    );
  });

  it("goes back to the default without testing the connection", async () => {
    mocks.saveMaxQuerySeconds.mockResolvedValue({ previous: 120 });
    expect(await saveProjectQueryTime(scope, null)).toMatchObject({ status: "saved" });
    expect(mocks.testClickHouseConnection).not.toHaveBeenCalled();
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { from: 120, to: "default" } }),
    );
  });

  it("doesn't audit a save that changes nothing", async () => {
    mocks.saveMaxQuerySeconds.mockResolvedValue({ previous: 60 });
    await saveProjectQueryTime(scope, 60);
    expect(mocks.recordAuditEvent).not.toHaveBeenCalled();
  });

  // The app's recommended profile caps max_execution_time at 25 with MAX: a
  // higher per-query value would fail every query with code 452.
  it("refuses a limit the ClickHouse user's profile stops sooner than", async () => {
    mocks.testClickHouseConnection.mockResolvedValue(profile(25));
    const outcome = await saveProjectQueryTime(scope, 120);
    expect(outcome).toMatchObject({ status: "profile-limit" });
    expect(outcome.status === "profile-limit" && outcome.message).toContain("at least 115");
    expect(mocks.saveMaxQuerySeconds).not.toHaveBeenCalled();
  });

  it("accepts a profile that allows at least ClickHouse's share of the limit", async () => {
    mocks.testClickHouseConnection.mockResolvedValue(profile(115));
    expect(await saveProjectQueryTime(scope, 120)).toMatchObject({ status: "saved" });
  });

  it("saves when ClickHouse can't be reached to check", async () => {
    mocks.testClickHouseConnection.mockRejectedValue(new ClickHouseConnectionError("down"));
    expect(await saveProjectQueryTime(scope, 120)).toMatchObject({ status: "saved" });
  });

  it("refuses an upload project, which reads the app's shared store", async () => {
    mocks.getClickHouseConnection.mockResolvedValue({ origin: "upload" });
    expect(await saveProjectQueryTime(scope, 120)).toMatchObject({ status: "no-connection" });
    mocks.getClickHouseConnection.mockResolvedValue(null);
    expect(await saveProjectQueryTime(scope, 120)).toMatchObject({ status: "no-connection" });
    expect(mocks.saveMaxQuerySeconds).not.toHaveBeenCalled();
  });
});
