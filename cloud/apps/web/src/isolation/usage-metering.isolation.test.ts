import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { usageMeterEvents } from "@/db/schema";
import {
  billableUsageTotal,
  getOrganizationUsageOverview,
  insertBillableUsage,
} from "@/lib/usage-metering/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let organisation: SeededOrganisation;
let otherOrganisation: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  organisation = await seedOrganisation("usage-metering");
  otherOrganisation = await seedOrganisation("usage-metering-other");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("usage metering ledger", () => {
  it("returns only the signed-in organization's usage in the daily overview", async () => {
    const completedAt = new Date("2026-10-02T10:00:00Z");
    await Promise.all([
      insertBillableUsage({
        requestId: randomUUID(),
        traceId: "c".repeat(32),
        projectId: organisation.production.id,
        transport: "rest",
        completedAt,
      }),
      insertBillableUsage({
        requestId: randomUUID(),
        traceId: "d".repeat(32),
        projectId: otherOrganisation.production.id,
        transport: "mcp",
        completedAt,
      }),
    ]);
    const now = new Date("2026-10-03T00:00:00Z");
    const other = await getOrganizationUsageOverview(otherOrganisation.organizationId, now);
    expect(other.currentTotal).toBe(1n);
    expect(other.mcpTotal).toBe(1n);
    expect(other.restTotal).toBe(0n);
    expect(other.days.find((day) => day.day === "2026-10-02")?.total).toBe(1n);
  });

  it("stores one billable row across duplicate and concurrent deliveries", async () => {
    const requestId = randomUUID();
    const completedAt = new Date("2026-10-01T12:00:00Z");
    const input = {
      requestId,
      traceId: "a".repeat(32),
      projectId: organisation.production.id,
      transport: "rest" as const,
      completedAt,
    };

    await Promise.all(Array.from({ length: 8 }, () => insertBillableUsage(input)));
    await insertBillableUsage(input);
    await expect(insertBillableUsage({ ...input, transport: "mcp" })).rejects.toThrow(
      /organization/,
    );
    expect(
      await billableUsageTotal(
        organisation.organizationId,
        new Date("2026-10-01T00:00:00Z"),
        new Date("2026-10-02T00:00:00Z"),
      ),
    ).toBe(1n);
    expect(
      await db.select().from(usageMeterEvents).where(eq(usageMeterEvents.requestId, requestId)),
    ).toEqual([
      expect.objectContaining({
        requestId,
        organizationId: organisation.organizationId,
        projectId: organisation.production.id,
        transport: "rest",
      }),
    ]);
  });

  it("refuses an event with an unknown project", async () => {
    const requestId = randomUUID();
    await expect(
      insertBillableUsage({
        requestId,
        traceId: "b".repeat(32),
        projectId: "unknown-project",
        transport: "mcp",
        completedAt: new Date(),
      }),
    ).rejects.toThrow(/organization/);
    expect(
      await db.select().from(usageMeterEvents).where(eq(usageMeterEvents.requestId, requestId)),
    ).toEqual([]);
  });
});
