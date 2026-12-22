import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents } from "@/db/schema";

/** "shared on purpose" choices stay with their project and merge under concurrency. */

import {
  confirmSharedDataset,
  readSharedDatasets,
} from "@/lib/customer-access/shared-datasets-store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("shared dataset confirmations (real Postgres)", () => {
  it("merges concurrent confirmations and never reaches a sibling project", async () => {
    await Promise.all(
      ["orders", "events"].map((dataset) =>
        confirmSharedDataset({
          projectId: acme.production.id,
          dataset,
          column: "tenant_id",
          userId: acme.ownerId,
        }),
      ),
    );
    const shared = await readSharedDatasets(acme.production.id);
    expect(Object.keys(shared ?? {}).sort()).toEqual(["events", "orders"]);
    expect(shared?.orders).toMatchObject({ column: "tenant_id", by: acme.ownerId });
    expect(await readSharedDatasets(acme.staging.id)).toBeNull();
    expect(await readSharedDatasets(globex.production.id)).toBeNull();

    // Each confirmation is audited in the confirming organisation only.
    const audited = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, acme.organizationId),
          eq(auditEvents.action, "dataset.shared_confirmed"),
        ),
      );
    expect(audited.map((event) => event.targetId).sort()).toEqual(["events", "orders"]);
    expect(audited[0]).toMatchObject({ actorUserId: acme.ownerId, targetType: "dataset" });
    const leaked = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, globex.organizationId));
    expect(leaked.filter((event) => event.action === "dataset.shared_confirmed")).toEqual([]);
  });
});
