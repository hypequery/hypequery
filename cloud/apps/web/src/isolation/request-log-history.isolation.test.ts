import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { gatewayRequestLogs } from "@/db/schema";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import { recordGatewayRequest, type RecordGatewayRequestInput } from "@/lib/request-logs/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let organisation: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  organisation = await seedOrganisation("request-log-history");
});

afterAll(async () => {
  await purgeIsolationRows();
});

function rowsFor(requestId: string) {
  return db
    .select({ status: gatewayRequestLogs.status, outcome: gatewayRequestLogs.outcomeCategory })
    .from(gatewayRequestLogs)
    .where(eq(gatewayRequestLogs.requestId, requestId));
}

/** Request ID is the at-most-once boundary for customer request history. */
describe("best-effort request history at the persistence boundary", () => {
  function input(requestId: string, status: number): RecordGatewayRequestInput {
    const startedAt = new Date();
    return {
      requestId,
      traceId: randomUUID().replaceAll("-", ""),
      projectId: organisation.production.id,
      transport: "rest",
      operation: "dataset-query",
      datasetName: "orders",
      method: "POST",
      path: "/api/analytics/orders/query",
      status,
      durationMs: 5,
      cacheStatus: "not-applicable",
      actorKind: "session",
      actorId: organisation.ownerId,
      outcomeCategory: status === 200 ? "success" : "executor-unavailable",
      startedAt,
      completedAt: startedAt,
    };
  }

  it("keeps the first row when a recorder retries the same request", async () => {
    const requestId = randomUUID();

    await recordGatewayRequest(input(requestId, 200));
    await expect(recordGatewayRequest(input(requestId, 503))).resolves.toBeUndefined();

    await expect(rowsFor(requestId)).resolves.toEqual([{ status: 200, outcome: "success" }]);
  });

  it("writes one row when concurrent recorders race on a request ID", async () => {
    const requestId = randomUUID();

    await Promise.all(
      Array.from({ length: 8 }, (_, attempt) =>
        recordGatewayRequest(input(requestId, attempt % 2 ? 503 : 200)),
      ),
    );

    await expect(rowsFor(requestId)).resolves.toHaveLength(1);
  });

  it("records one row from the gateway recorder however often it is finished", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const requestId = randomUUID();
    const record = createGatewayInvocationRecord({
      requestId,
      traceId: randomUUID().replaceAll("-", ""),
      projectId: organisation.production.id,
      transport: "mcp",
      operation: "dataset-query",
      datasetName: "orders",
      method: "MCP",
      path: "/query_dataset",
      cacheStatus: "not-applicable",
      actorKind: "session",
      actorId: organisation.ownerId,
    });

    await Promise.all([
      record.finish(Response.json({ data: [] })),
      record.finish(Response.json({ error: "late" }, { status: 503 })),
    ]);
    await record.finish(Response.json({ error: "later" }, { status: 500 }));

    await expect(rowsFor(requestId)).resolves.toEqual([{ status: 200, outcome: "success" }]);
    vi.restoreAllMocks();
  });
});
