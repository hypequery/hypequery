import { describe, expect, it, vi } from "vitest";
import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { createInvocationRecord } from "./recorder";

const start = {
  requestId: "request-id",
  traceId: "b".repeat(32),
  projectId: "project-id",
  transport: "rest" as const,
  operation: "dataset-query" as const,
  method: "POST",
  path: "/api/analytics/orders/query",
  cacheStatus: "not-applicable" as const,
  actorKind: "credential" as const,
  actorId: "credential-id",
  tenantId: "customer-42",
};

describe("gateway invocation recorder", () => {
  it("records the final response once with its serialized byte count", async () => {
    const write = vi.fn(async () => undefined);
    const times = [new Date("2026-09-21T10:00:00.000Z"), new Date("2026-09-21T10:00:00.025Z")];
    const record = createInvocationRecord(start, {
      now: () => times.shift()!,
      write,
    });
    const response = Response.json({ data: [], meta: { rowCount: 0 } });

    await record.finish(response);
    await record.finish(
      Response.json({ should: "not replace the first outcome" }, { status: 500 }),
    );

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({
      ...start,
      status: 200,
      outcomeCategory: "success",
      durationMs: 25,
      responseBytes: new TextEncoder().encode('{"data":[],"meta":{"rowCount":0}}').byteLength,
      startedAt: new Date("2026-09-21T10:00:00.000Z"),
      completedAt: new Date("2026-09-21T10:00:00.025Z"),
    });
    await expect(response.json()).resolves.toEqual({ data: [], meta: { rowCount: 0 } });
  });

  it("does not consume a response body when measurement cannot clone it", async () => {
    const write = vi.fn(async () => undefined);
    const response = new Response("streamed");
    await response.text();
    const record = createInvocationRecord(start, { write });

    await record.finish(response);

    expect(write).toHaveBeenCalledWith(expect.objectContaining({ responseBytes: null }));
  });

  it("preserves a precise protocol outcome and metadata", async () => {
    const write = vi.fn(async () => undefined);
    const record = createInvocationRecord(start, { write });
    const query = validateProtocolSemanticQuery({
      kind: "dataset",
      dataset: "orders",
      measures: ["revenue"],
    });
    if (query.kind !== "dataset") throw new Error("Expected a dataset query.");

    await record.finish(Response.json({ error: "invalid" }, { status: 400 }), {
      outcomeCategory: "tenant-required",
      failureCode: "HQ_SEMANTIC_TENANT_REQUIRED",
      requestBody: query,
      datasetName: "orders",
      activationRevision: "revision-3",
      releaseIdentity: "release-7",
    });

    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        outcomeCategory: "tenant-required",
        failureCode: "HQ_SEMANTIC_TENANT_REQUIRED",
        requestBody: expect.objectContaining({
          kind: "dataset",
          dataset: "orders",
          measures: ["revenue"],
        }),
        datasetName: "orders",
        activationRevision: "revision-3",
        releaseIdentity: "release-7",
      }),
    );
  });
});
