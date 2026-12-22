import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  list: [] as { signal?: AbortSignal; resolve: (value: unknown) => void }[],
}));
vi.mock("./executor-client", () => ({
  executionCancelled: () => ({ ok: false, failure: { category: "cancelled" } }),
  invokeExecutionService: vi.fn(
    (input: { signal?: AbortSignal }) =>
      new Promise((resolve) => calls.list.push({ ...input, resolve })),
  ),
}));

import {
  executionKey,
  inflightExecutionCount,
  invokeExecutionServiceShared,
} from "./inflight-executions";

const request = (overrides: Record<string, unknown> = {}) =>
  ({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: crypto.randomUUID(),
    target: { projectId: "project-1" },
    activationRevision: "rev-1",
    principal: { subject: "user-1", roles: ["member"], scopes: [] },
    operation: { kind: "query", dataset: "orders", measures: ["revenue"] },
    ...overrides,
  }) as never;
const ok = { ok: true, result: { meta: { rowCount: 1 }, data: [{ revenue: 7 }] } };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  calls.list.length = 0;
});

describe("in-flight deduplication", () => {
  it("runs identical executions once and gives every caller the result", async () => {
    const first = invokeExecutionServiceShared({ request: request() });
    const second = invokeExecutionServiceShared({ request: request() });
    expect(calls.list).toHaveLength(1);
    calls.list[0]!.resolve(ok);
    expect(await first).toEqual({ result: ok, shared: false });
    expect(await second).toEqual({ result: ok, shared: true });
    expect(inflightExecutionCount()).toBe(0);
  });

  it("ignores key order and the request id, but never shares across callers or queries", () => {
    expect(executionKey(request())).toBe(
      executionKey(
        request({ operation: { measures: ["revenue"], dataset: "orders", kind: "query" } }),
      ),
    );
    expect(executionKey(request())).not.toBe(
      executionKey(request({ principal: { subject: "user-2", roles: ["member"], scopes: [] } })),
    );
    expect(executionKey(request())).not.toBe(executionKey(request({ tenantId: "t-1" })));
    expect(executionKey(request())).not.toBe(
      executionKey(
        request({ operation: { kind: "query", dataset: "orders", measures: ["trips"] } }),
      ),
    );
  });

  it("never shares across different permission sets or constraints", () => {
    const visibility = (measures: string[]) => ({
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: { orders: { dimensions: "*", measures } },
    });
    const accountIs = (value: number) => [
      {
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "account_id" },
        right: { kind: "literal", value },
      },
    ];
    expect(executionKey(request({ constraints: accountIs(1) }))).not.toBe(
      executionKey(request({ constraints: accountIs(2) })),
    );
    expect(executionKey(request())).not.toBe(executionKey(request({ constraints: accountIs(1) })));
    expect(executionKey(request({ fieldVisibility: visibility(["revenue"]) }))).not.toBe(
      executionKey(request({ fieldVisibility: visibility(["revenue", "margin"]) })),
    );
  });

  it("keeps running while anyone still waits, and stops when everyone has gone", async () => {
    const leaving = new AbortController();
    const staying = new AbortController();
    const left = invokeExecutionServiceShared({ request: request(), signal: leaving.signal });
    const stays = invokeExecutionServiceShared({ request: request(), signal: staying.signal });
    const shared = calls.list[0]!.signal!;
    leaving.abort();
    // The one who left is told it was cancelled, as the executor client says.
    expect((await left).result).toMatchObject({ ok: false, failure: { category: "cancelled" } });
    expect(shared.aborted).toBe(false);
    calls.list[0]!.resolve(ok);
    expect((await stays).result).toBe(ok);

    const only = new AbortController();
    const alone = invokeExecutionServiceShared({ request: request(), signal: only.signal });
    only.abort();
    expect((await alone).result).toMatchObject({ ok: false });
    expect(calls.list[1]!.signal!.aborted).toBe(true);
  });

  it("runs nothing for a caller that has already gone", async () => {
    const { result, shared } = await invokeExecutionServiceShared({
      request: request(),
      signal: AbortSignal.abort(),
    });
    expect(result).toMatchObject({ ok: false, failure: { category: "cancelled" } });
    expect(shared).toBe(false);
    expect(calls.list).toHaveLength(0);
  });

  it("starts afresh once an execution has finished", async () => {
    const first = invokeExecutionServiceShared({ request: request() });
    calls.list[0]!.resolve(ok);
    await first;
    await settle();
    void invokeExecutionServiceShared({ request: request() });
    expect(calls.list).toHaveLength(2);
  });
});
