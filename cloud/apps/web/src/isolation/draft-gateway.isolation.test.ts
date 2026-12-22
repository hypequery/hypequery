import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { gatewayRequestLogs } from "@/db/schema";
import { recordGatewayRequest } from "@/lib/request-logs/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let organisation: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  organisation = await seedOrganisation("draft-gateway");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("request logs for draft traffic", () => {
  it("labels draft rows with draft_id and leaves live rows null", async () => {
    const startedAt = new Date();
    const common = {
      traceId: randomUUID().replaceAll("-", ""),
      projectId: organisation.production.id,
      transport: "rest" as const,
      operation: "dataset-query" as const,
      method: "POST",
      path: "/api/analytics/orders",
      status: 200,
      durationMs: 5,
      cacheStatus: "not-applicable" as const,
      actorKind: "session" as const,
      actorId: organisation.ownerId,
      outcomeCategory: "success" as const,
      startedAt,
      completedAt: startedAt,
    };
    const draftRequestId = randomUUID();
    const liveRequestId = randomUUID();
    const draftId = randomUUID();

    await recordGatewayRequest({
      ...common,
      requestId: draftRequestId,
      draftId,
      activationRevision: null,
      releaseIdentity: "d".repeat(64),
    });
    await recordGatewayRequest({
      ...common,
      requestId: liveRequestId,
      activationRevision: "a".repeat(64),
      releaseIdentity: "c".repeat(64),
    });

    const rows = await db
      .select({
        requestId: gatewayRequestLogs.requestId,
        draftId: gatewayRequestLogs.draftId,
        activationRevision: gatewayRequestLogs.activationRevision,
        releaseIdentity: gatewayRequestLogs.releaseIdentity,
      })
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.projectId, organisation.production.id));
    const byId = new Map(rows.map((row) => [row.requestId, row]));
    expect(byId.get(draftRequestId)).toMatchObject({
      draftId,
      activationRevision: null,
      releaseIdentity: "d".repeat(64),
    });
    expect(byId.get(liveRequestId)).toMatchObject({ draftId: null });
  });
});
