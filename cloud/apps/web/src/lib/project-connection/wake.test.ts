import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: vi.fn(),
}));

import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { ExecutorConnectionError } from "@/lib/execution/executor-connection-client";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { resetConnectionWakeCache, wakeProjectConnection, WAKE_TIMEOUT_MS } from "./wake";

const target = {
  project: { id: "project-id", protocolName: "acme:analytics" },
  target: { project: "acme:analytics", environment: "production" },
} as unknown as ProvisionedDeploymentTarget;

const saved = {
  host: "https://example.clickhouse.cloud:8443",
  stored: { projectId: "project-id" },
};

function wrapped(code: ConstructorParameters<typeof ExecutorConnectionError>[0]) {
  const error = new ClickHouseConnectionError(new ExecutorConnectionError(code).message);
  error.cause = new ExecutorConnectionError(code);
  return error;
}

describe("waking a project's ClickHouse", () => {
  let clock = 0;
  const now = () => clock;
  const stored = vi.fn();
  const query = vi.fn();
  const wake = () => wakeProjectConnection(target, { now, stored, query });

  beforeEach(() => {
    resetConnectionWakeCache();
    clock = 1_000_000;
    stored.mockReset().mockResolvedValue(saved);
    query.mockReset().mockResolvedValue("1\n");
  });

  it("pings with SELECT 1 and a timeout long enough for an idle service to resume", async () => {
    await expect(wake()).resolves.toEqual({ status: "ok" });
    expect(stored).toHaveBeenCalledWith(target.target);
    expect(query).toHaveBeenCalledWith(saved, "SELECT 1", {
      maxBytes: 1_024,
      timeoutMs: WAKE_TIMEOUT_MS,
    });
    expect(WAKE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });

  it("doesn't ping a project with nothing saved, or the hosted upload store", async () => {
    stored.mockResolvedValueOnce(null);
    await expect(wake()).resolves.toEqual({ status: "not-configured" });
    stored.mockResolvedValueOnce({ ...saved, hostedUpload: true });
    await expect(wake()).resolves.toEqual({ status: "skipped" });
    expect(query).not.toHaveBeenCalled();
  });

  it("tells an unreachable host from refused credentials and from hypequery's own outage", async () => {
    query.mockRejectedValueOnce(new ClickHouseConnectionError("Connection timed out."));
    await expect(wake()).resolves.toEqual({
      status: "unreachable",
      message: "Connection timed out.",
    });

    query.mockRejectedValueOnce(
      new ClickHouseConnectionError("Authentication failed.", 516, "access"),
    );
    await expect(wake()).resolves.toMatchObject({ status: "rejected" });

    query.mockRejectedValueOnce(wrapped("HQ_EXEC_CONNECTION_UNAVAILABLE"));
    await expect(wake()).resolves.toMatchObject({ status: "rejected" });

    query.mockRejectedValueOnce(wrapped("HQ_CLOUD_EXECUTOR_UNREACHABLE"));
    await expect(wake()).resolves.toMatchObject({ status: "unavailable" });

    query.mockRejectedValueOnce(new Error("boom"));
    await expect(wake()).resolves.toMatchObject({ status: "unavailable" });
  });

  it("counts an error ClickHouse itself returned as reachable", async () => {
    query.mockRejectedValueOnce(new ClickHouseConnectionError("Memory limit", 241, "query"));
    await expect(wake()).resolves.toEqual({ status: "ok" });
  });

  it("shares one ping between tabs opening at once, and reuses an answer for a minute", async () => {
    const [first, second] = await Promise.all([wake(), wake()]);
    expect(first).toEqual({ status: "ok" });
    expect(second).toEqual({ status: "ok" });
    expect(query).toHaveBeenCalledTimes(1);

    clock += 59_000;
    await wake();
    expect(query).toHaveBeenCalledTimes(1);

    clock += 2_000;
    await wake();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("never reuses a failure, so Retry tries again", async () => {
    query.mockRejectedValueOnce(new ClickHouseConnectionError("Connection timed out."));
    await expect(wake()).resolves.toMatchObject({ status: "unreachable" });
    await expect(wake()).resolves.toEqual({ status: "ok" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("reads the saved connection again after a read of it failed", async () => {
    stored.mockRejectedValueOnce(new Error("database is down"));
    await expect(wake()).rejects.toThrow("database is down");
    await expect(wake()).resolves.toEqual({ status: "ok" });
  });
});
