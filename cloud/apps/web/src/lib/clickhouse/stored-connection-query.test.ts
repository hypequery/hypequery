import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  configured: vi.fn(() => true),
  queryStoredConnection: vi.fn(),
  decryptStoredConnectionForDevelopment: vi.fn(),
}));

vi.mock("@/lib/execution/executor-destination", () => ({
  isExecutionPoolConfigured: mocks.configured,
}));
vi.mock("@/lib/execution/executor-connection-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/execution/executor-connection-client")>()),
  queryStoredConnection: mocks.queryStoredConnection,
}));
vi.mock("./connection-store", () => ({
  decryptStoredConnectionForDevelopment: mocks.decryptStoredConnectionForDevelopment,
}));

import { ExecutorConnectionError } from "@/lib/execution/executor-connection-client";
import type { StoredClickHouseConnection } from "./stored-connection";
import {
  ClickHouseConnectionError,
  queryClickHouse,
  savedConnectionUnusable,
} from "./test-connection";

const stored: StoredClickHouseConnection = {
  host: "https://ch.example.com:8443",
  database: "analytics",
  databases: ["analytics"],
  username: "cloud",
  stored: { projectId: "project-1" },
};

beforeEach(() => {
  mocks.configured.mockReturnValue(true);
  mocks.queryStoredConnection.mockReset();
  mocks.decryptStoredConnectionForDevelopment.mockReset();
});

describe("queries through a saved connection (decision 0021)", () => {
  it("sends the target, never a password, to the executor", async () => {
    mocks.queryStoredConnection.mockResolvedValue({
      ok: true,
      outcome: "answered",
      status: 200,
      exceptionCode: null,
      body: "1\n",
    });
    await expect(
      queryClickHouse(stored, "SELECT 1", {
        maxBytes: 1_024,
        timeoutMs: 8_000,
        settings: { max_execution_time: 5 },
        params: { table: "events" },
      }),
    ).resolves.toBe("1\n");
    expect(mocks.queryStoredConnection).toHaveBeenCalledWith(
      { projectId: "project-1" },
      {
        sql: "SELECT 1",
        settings: { max_execution_time: 5 },
        params: { table: "events" },
        maxBytes: 1_024,
        timeoutMs: 8_000,
      },
    );
    expect(JSON.stringify(mocks.queryStoredConnection.mock.calls)).not.toContain("password");
    expect(mocks.decryptStoredConnectionForDevelopment).not.toHaveBeenCalled();
  });

  it("classifies ClickHouse's answer as a direct query would", async () => {
    mocks.queryStoredConnection.mockResolvedValue({
      ok: true,
      outcome: "answered",
      status: 404,
      exceptionCode: 60,
      body: "Code: 60. DB::Exception: Unknown table expression identifier 'nope'. (UNKNOWN_TABLE) (version 26.9.1.1)",
    });
    const error = await queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ClickHouseConnectionError);
    expect(error).toMatchObject({
      kind: "query",
      exceptionCode: 60,
      message: "Unknown table expression identifier 'nope'. (UNKNOWN_TABLE)",
    });
  });

  it("reports an authentication failure as access", async () => {
    mocks.queryStoredConnection.mockResolvedValue({
      ok: true,
      outcome: "answered",
      status: 516,
      exceptionCode: 516,
      body: "Code: 516. DB::Exception: cloud: Authentication failed",
    });
    await expect(
      queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }),
    ).rejects.toMatchObject({ kind: "access" });
  });

  it.each([
    ["ENOTFOUND", "Could not resolve the ClickHouse host."],
    ["TIMEOUT", "Connection timed out. Check the host, port, and network access rules."],
    ["ETIMEDOUT", "Connection timed out. Check the host, port, and network access rules."],
    ["ECONNREFUSED", "Connection was refused. Check the host, port, and network access rules."],
    ["BLOCKED", "The ClickHouse host must resolve to a public network address."],
    ["TOO_LARGE", "ClickHouse returned an unexpectedly large response."],
  ])("names the transport failure %s as before", async (code, message) => {
    mocks.queryStoredConnection.mockResolvedValue({ ok: true, outcome: "unreachable", code });
    await expect(
      queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }),
    ).rejects.toMatchObject({ kind: "connection", message });
  });

  it("reports an unreachable host as a connection problem, not as an executor fault", async () => {
    // What the executor answers when its readonly probe never reached the host.
    mocks.queryStoredConnection.mockResolvedValue({
      ok: true,
      outcome: "unreachable",
      code: "TIMEOUT",
    });
    const error = await queryClickHouse(stored, "SELECT 1", {
      maxBytes: 8_192,
      timeoutMs: 8_000,
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(ClickHouseConnectionError);
    expect(error).toMatchObject({
      kind: "connection",
      message: "Connection timed out. Check the host, port, and network access rules.",
    });
    expect(error.message).not.toMatch(/execution service/);
  });

  it("reports a timeout bounded by the caller's deadline as the time budget", async () => {
    mocks.queryStoredConnection.mockResolvedValue({
      ok: true,
      outcome: "unreachable",
      code: "TIMEOUT",
    });
    await expect(
      queryClickHouse(stored, "SELECT 1", {
        maxBytes: 1,
        timeoutMs: 60_000,
        deadlineMs: Date.now() + 5_000,
      }),
    ).rejects.toMatchObject({ message: "ClickHouse query exceeded its time budget." });
    expect(mocks.queryStoredConnection.mock.calls[0]![1].timeoutMs).toBeLessThanOrEqual(5_000);
  });

  it("turns an executor refusal into a connection error without its internals", async () => {
    mocks.queryStoredConnection.mockRejectedValue(
      new ExecutorConnectionError("HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"),
    );
    await expect(
      queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }),
    ).rejects.toMatchObject({
      kind: "connection",
      message: "No ClickHouse connection has been saved.",
    });
  });

  it("says the saved connection couldn't be found, not that ClickHouse was unreachable", async () => {
    mocks.queryStoredConnection.mockRejectedValue(
      new ExecutorConnectionError("HQ_EXEC_TARGET_NOT_FOUND"),
    );
    const error = await queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      kind: "connection",
      message: "hypequery couldn't find this project's saved ClickHouse connection.",
    });
    expect(savedConnectionUnusable(error as ClickHouseConnectionError)).toBe(true);
  });

  it("keeps the unreachable wording when the executor itself can't be reached", async () => {
    mocks.queryStoredConnection.mockRejectedValue(
      new ExecutorConnectionError("HQ_CLOUD_EXECUTOR_UNREACHABLE"),
    );
    const error = await queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }).catch(
      (caught: unknown) => caught,
    );
    expect((error as Error).message).toContain("couldn't reach ClickHouse");
    expect(savedConnectionUnusable(error as ClickHouseConnectionError)).toBe(false);
  });

  it("refuses a deadline that has already passed without calling the executor", async () => {
    await expect(
      queryClickHouse(stored, "SELECT 1", {
        maxBytes: 1,
        timeoutMs: 1_000,
        deadlineMs: Date.now() - 1,
      }),
    ).rejects.toMatchObject({ message: "ClickHouse query exceeded its time budget." });
    expect(mocks.queryStoredConnection).not.toHaveBeenCalled();
  });

  it("uses the local development decrypt only when no executor is configured", async () => {
    mocks.configured.mockReturnValue(false);
    mocks.decryptStoredConnectionForDevelopment.mockResolvedValue(null);
    await expect(
      queryClickHouse(stored, "SELECT 1", { maxBytes: 1, timeoutMs: 1 }),
    ).rejects.toMatchObject({ message: "No ClickHouse connection has been saved." });
    expect(mocks.decryptStoredConnectionForDevelopment).toHaveBeenCalledWith(stored.stored);
    expect(mocks.queryStoredConnection).not.toHaveBeenCalled();
  });
});
