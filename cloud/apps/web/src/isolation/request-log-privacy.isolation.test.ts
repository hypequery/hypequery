import { randomUUID } from "node:crypto";
import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { gatewayRequestLogs } from "@/db/schema";
import { getRequestLogOverview, recordGatewayRequest } from "@/lib/request-logs/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let organisation: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  organisation = await seedOrganisation("request-log-privacy");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("request log privacy at the persistence boundary", () => {
  it("stores only validated semantic queries and omits bodies from member views", async () => {
    const startedAt = new Date();
    const requestId = randomUUID();
    const invalidRequestId = randomUUID();
    const oldWriterRequestId = randomUUID();
    const common = {
      traceId: randomUUID().replaceAll("-", ""),
      projectId: organisation.production.id,
      transport: "rest" as const,
      operation: "dataset-query" as const,
      datasetName: "orders",
      method: "POST",
      path: "/api/analytics/datasets/orders/query",
      status: 200,
      durationMs: 5,
      cacheStatus: "miss" as const,
      actorKind: "session" as const,
      actorId: organisation.ownerId,
      outcomeCategory: "success" as const,
      startedAt,
      completedAt: startedAt,
    };
    const semanticQuery = validateProtocolSemanticQuery({
      kind: "dataset",
      dataset: "orders",
      filters: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name: "status" },
          right: { kind: "literal", value: "private-value" },
        },
      ],
    });
    if (semanticQuery.kind !== "dataset") throw new Error("Expected a dataset query.");

    await recordGatewayRequest({ ...common, requestId, requestBody: semanticQuery });
    await recordGatewayRequest({
      ...common,
      requestId: invalidRequestId,
      requestBody: { ...semanticQuery, arbitrarySecret: "must-not-persist" } as never,
    });
    await db.insert(gatewayRequestLogs).values({
      ...common,
      requestId: oldWriterRequestId,
      requestBody: { rawToken: "must-not-persist" },
    });

    const memberView = await getRequestLogOverview(organisation.production.id);
    const ownerView = await getRequestLogOverview(organisation.production.id, {
      includeRequestBodies: true,
    });
    expect(memberView.entries).toHaveLength(3);
    expect(memberView.entries.every((entry) => entry.requestBody === null)).toBe(true);
    expect(ownerView.entries.find((entry) => entry.requestId === requestId)?.requestBody).toEqual(
      semanticQuery,
    );
    expect(
      ownerView.entries.find((entry) => entry.requestId === invalidRequestId)?.requestBody,
    ).toBeNull();
    expect(
      ownerView.entries.find((entry) => entry.requestId === oldWriterRequestId)?.requestBody,
    ).toBeNull();
    const [oldWriterRow] = await db
      .select({ requestBody: gatewayRequestLogs.requestBody })
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.requestId, oldWriterRequestId));
    expect(oldWriterRow?.requestBody).toBeNull();
  });
});
