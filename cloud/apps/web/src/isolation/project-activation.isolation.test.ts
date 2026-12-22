import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { projectActivationEvents } from "@/db/schema";
import { readProjectActivationSummary, recordProjectActivationEvent } from "@/lib/activation/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("activation-acme");
  globex = await seedOrganisation("activation-globex");
});

afterAll(purgeIsolationRows);

describe("project activation events", () => {
  it("are idempotent, digest their event identity and remain project-isolated", async () => {
    const input = {
      projectId: acme.production.id,
      milestone: "cloud_first_query_succeeded" as const,
      source: "cloud_chat" as const,
      eventKey: "req-sensitive-internal-identity",
      occurredAt: new Date("2026-01-02T03:04:05.000Z"),
    };

    await expect(recordProjectActivationEvent(input)).resolves.toEqual({ recorded: true });
    await expect(recordProjectActivationEvent(input)).resolves.toEqual({ recorded: false });
    await expect(
      recordProjectActivationEvent({
        ...input,
        eventKey: "a-separate-successful-query-attempt",
        occurredAt: new Date("2026-01-02T03:05:05.000Z"),
      }),
    ).resolves.toEqual({ recorded: false });
    await recordProjectActivationEvent({
      projectId: globex.production.id,
      milestone: "published_first_release",
      source: "publication",
      eventKey: "first-publication",
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    const acmeRows = await db
      .select()
      .from(projectActivationEvents)
      .where(eq(projectActivationEvents.projectId, acme.production.id));
    expect(acmeRows).toHaveLength(1);
    expect(acmeRows[0]!.eventKey).toMatch(/^[a-f0-9]{64}$/);
    expect(acmeRows[0]!.eventKey).not.toContain("req-sensitive");

    await expect(readProjectActivationSummary(acme.production.id)).resolves.toMatchObject({
      milestones: { cloud_first_query_succeeded: "2026-01-02T03:04:05.000Z" },
      nextAction: "publish",
    });
    await expect(readProjectActivationSummary(globex.production.id)).resolves.toEqual({
      milestones: { published_first_release: "2026-01-01T00:00:00.000Z" },
      externallyActivatedAt: null,
      nextAction: "ask-first-question",
    });
  });
});
