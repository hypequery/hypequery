import { Agent } from "node:http";
import type { DatabaseAdapter, QueryExecutionOptions } from "@hypequery/clickhouse";
import { describe, expect, it, vi } from "vitest";
import {
  correlateClickHouseQueries,
  withClickHouseQueryCorrelation,
} from "./clickhouse-correlation.js";
import {
  dropIdleSockets,
  failedBeforeResponse,
  MIN_RETRY_BUDGET_MS,
  shouldRetry,
} from "./clickhouse-retry.js";
import { BlockedAddressError } from "./network-guard.js";

const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

/** A Node socket error, as the ClickHouse client rejects with it. */
const socketError = (code: string, message = `read ${code}`) =>
  Object.assign(new Error(message), { code });
/** A ClickHouse exception, as the client parses it from the response. */
const clickHouseError = (code: string, type: string) =>
  Object.assign(new Error(`Code: ${code}. DB::Exception: ${type}`), { code, type });

function fakeAdapter(outcomes: Array<unknown>) {
  const calls: Array<QueryExecutionOptions | undefined> = [];
  const adapter: DatabaseAdapter = {
    name: "clickhouse",
    query: vi.fn(async (_sql: string, _params?: unknown[], options?: QueryExecutionOptions) => {
      calls.push(options);
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      return (next ?? []) as never[];
    }) as DatabaseAdapter["query"],
  };
  return { adapter, calls };
}

describe("which failures are retried", () => {
  it("retries a query nothing came back from", () => {
    for (const code of ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN"]) {
      expect(failedBeforeResponse(socketError(code))).toBe(true);
    }
    // Node's "socket hang up": the socket closed before any response.
    expect(failedBeforeResponse(socketError("ECONNRESET", "socket hang up"))).toBe(true);
    // Wrapped by a caller, the socket error is still found.
    expect(failedBeforeResponse(new Error("query failed", { cause: socketError("EPIPE") }))).toBe(
      true,
    );
  });

  it("never retries a query ClickHouse refused or stopped", () => {
    expect(failedBeforeResponse(clickHouseError("159", "TIMEOUT_EXCEEDED"))).toBe(false);
    expect(failedBeforeResponse(clickHouseError("241", "MEMORY_LIMIT_EXCEEDED"))).toBe(false);
    expect(failedBeforeResponse(clickHouseError("158", "TOO_MANY_ROWS"))).toBe(false);
    expect(failedBeforeResponse(Object.assign(new Error("x"), { code: 516 }))).toBe(false);
  });

  it("never retries a response cut off part-way, a blocked host or an unknown failure", () => {
    expect(failedBeforeResponse(socketError("ECONNRESET", "aborted"))).toBe(false);
    expect(failedBeforeResponse(new BlockedAddressError())).toBe(false);
    expect(failedBeforeResponse(new Error("Timeout error."))).toBe(false);
    expect(failedBeforeResponse(socketError("ENOTFOUND"))).toBe(false);
    expect(failedBeforeResponse(undefined)).toBe(false);
  });

  it("never retries once the caller has gone or the deadline is too close", () => {
    const error = socketError("ECONNRESET");
    const aborted = AbortSignal.abort();
    expect(shouldRetry(error, aborted, undefined, 0)).toBe(false);
    expect(shouldRetry(error, undefined, 10_000, 10_000 - MIN_RETRY_BUDGET_MS + 1)).toBe(false);
    expect(shouldRetry(error, undefined, 10_000, 10_000 - MIN_RETRY_BUDGET_MS)).toBe(true);
    expect(shouldRetry(error, undefined, undefined, 0)).toBe(true);
  });
});

describe("the retry at the adapter", () => {
  it("sends a query once more, on a fresh connection, when nothing came back", async () => {
    const { adapter, calls } = fakeAdapter([socketError("ECONNRESET"), [{ n: 1 }]]);
    const freshConnection = vi.fn();
    const wrapped = correlateClickHouseQueries(adapter, { freshConnection });

    const rows = await withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1"));

    expect(rows).toEqual([{ n: 1 }]);
    expect(calls).toHaveLength(2);
    expect(freshConnection).toHaveBeenCalledTimes(1);
    // Each attempt is its own ClickHouse query: the first may still be running.
    expect(calls.map((call) => call?.queryId)).toEqual([`${REQUEST_ID}:1`, `${REQUEST_ID}:2`]);
  });

  it("retries only once", async () => {
    const { adapter, calls } = fakeAdapter([socketError("ECONNRESET"), socketError("EPIPE")]);
    const wrapped = correlateClickHouseQueries(adapter);

    await expect(
      withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1")),
    ).rejects.toMatchObject({ code: "EPIPE" });
    expect(calls).toHaveLength(2);
  });

  it("does not retry a ClickHouse time, memory or row limit", async () => {
    for (const error of [
      clickHouseError("159", "TIMEOUT_EXCEEDED"),
      clickHouseError("241", "MEMORY_LIMIT_EXCEEDED"),
      clickHouseError("158", "TOO_MANY_ROWS"),
    ]) {
      const { adapter, calls } = fakeAdapter([error, []]);
      const wrapped = correlateClickHouseQueries(adapter);
      await expect(
        withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1")),
      ).rejects.toBe(error);
      expect(calls).toHaveLength(1);
    }
  });

  it("does not retry past the request's deadline", async () => {
    const { adapter, calls } = fakeAdapter([socketError("ECONNRESET"), []]);
    const wrapped = correlateClickHouseQueries(adapter, { now: () => 29_500 });

    await expect(
      withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1"), {
        deadlineAt: 30_000,
      }),
    ).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(calls).toHaveLength(1);
  });

  it("does not retry a query whose caller has gone", async () => {
    const controller = new AbortController();
    const { adapter, calls } = fakeAdapter([socketError("ECONNRESET"), []]);
    const query = vi.fn(async (...args: Parameters<DatabaseAdapter["query"]>) => {
      controller.abort();
      return adapter.query(...args);
    });
    const wrapped = correlateClickHouseQueries({ ...adapter, query: query as never });

    await expect(
      withClickHouseQueryCorrelation(REQUEST_ID, () =>
        wrapped.query("SELECT 1", [], { abortSignal: controller.signal }),
      ),
    ).rejects.toMatchObject({ code: "ECONNRESET" });
    expect(calls).toHaveLength(1);
  });
});

describe("the invocation's time limit at the adapter", () => {
  it("adds max_execution_time when the invocation's deadline isn't the default", async () => {
    const { adapter, calls } = fakeAdapter([[], []]);
    const wrapped = correlateClickHouseQueries(adapter, { acceptsSettings: true });

    await withClickHouseQueryCorrelation(
      REQUEST_ID,
      () => wrapped.query("SELECT 1", [], { clickhouseSettings: { max_threads: 2 } }),
      { maxExecutionSeconds: 115 },
    );
    // No budget: the pool's own settings, exactly as before.
    await withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1"));

    expect(calls[0]?.clickhouseSettings).toEqual({ max_threads: 2, max_execution_time: 115 });
    expect(calls[1]?.clickhouseSettings).toBeUndefined();
  });

  it("sends a readonly = 1 user no setting", async () => {
    const { adapter, calls } = fakeAdapter([[]]);
    const wrapped = correlateClickHouseQueries(adapter, { acceptsSettings: false });

    await withClickHouseQueryCorrelation(REQUEST_ID, () => wrapped.query("SELECT 1"), {
      maxExecutionSeconds: 115,
    });

    expect(calls[0]?.clickhouseSettings).toBeUndefined();
  });
});

describe("a fresh connection for the retry", () => {
  it("closes only idle sockets", () => {
    const idle = { destroy: vi.fn() };
    const agent = new Agent({ keepAlive: true });
    Object.assign(agent, { freeSockets: { "clickhouse:443:": [idle] } });

    dropIdleSockets(agent);

    expect(idle.destroy).toHaveBeenCalledTimes(1);
    agent.destroy();
  });
});
