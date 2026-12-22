import { toPlainJson } from "@/lib/plain-json";
import { beforeEach, afterEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deploymentDrafts, semanticDrafts } from "@/db/schema";
import {
  semanticsSchema as schema,
  semanticsContract as contract,
  semanticGroups,
} from "@hypequery/onboard-engine/testing/column-semantics-fixture";
import { runColumnSemantics } from "@hypequery/onboard-engine/column-semantics";
import {
  readDraft,
  saveColumnSemantics,
  saveDraftContract,
} from "@/lib/semantic-draft/draft/store";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";
let organisation: SeededOrganisation;
beforeEach(async () => {
  await purgeIsolationRows();
  organisation = await seedOrganisation("semantics");
});
afterEach(purgeIsolationRows);
describe("column semantics persistence", () => {
  it("commits proof and explicit unit decisions atomically, rejects cross-project and stale-schema writes, and invalidates changed model evidence", async () => {
    const env = organisation.production,
      id = crypto.randomUUID();
    await db.insert(deploymentDrafts).values({
      id,
      projectId: env.id,
      name: `columns-${id}`,
      source: "chat",
      createdByUserId: organisation.ownerId,
    });
    await db.insert(semanticDrafts).values({
      deploymentDraftId: id,
      projectId: env.id,
      createdByUserId: organisation.ownerId,
      updatedByUserId: organisation.ownerId,
      contract: toPlainJson(contract) as never,
      schema,
    });
    const draft = (await readDraft(env.id, id))!;
    const report = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      Date.now,
      [{ dataset: "sales", measure: "revenue", column: "currency" }],
    );
    await expect(
      saveColumnSemantics(
        { ...draft, projectId: organisation.other.id },
        report,
        organisation.ownerId,
      ),
    ).rejects.toThrow();
    expect(await readDraftLedger(env.id, id)).toEqual([]);
    await saveColumnSemantics(draft, report, organisation.ownerId);
    const current = (await readDraft(env.id, id))!;
    expect(current.revision).toBe(draft.revision + 1);
    expect(current.schema.columnSemantics?.unitBindings).toEqual(report.unitBindings);
    const entries = await readDraftLedger(env.id, id);
    expect(
      entries.some(
        (entry) => entry.kind === "decision" && entry.appliesTo.measures.includes("sales.revenue"),
      ),
    ).toBe(true);
    expect(entries.some((entry) => entry.proof && entry.confidence === "low")).toBe(true);
    const concurrentSchema = {
      ...current.schema,
      tables: current.schema.tables.map((table) => ({ ...table, comment: "Concurrent metadata" })),
    };
    await db
      .update(semanticDrafts)
      .set({ schema: concurrentSchema })
      .where(eq(semanticDrafts.deploymentDraftId, id));
    await expect(saveColumnSemantics(current, report, organisation.ownerId)).rejects.toThrow();
    expect((await readDraft(env.id, id))?.schema.tables[0]?.comment).toBe("Concurrent metadata");
    expect(await readDraftLedger(organisation.other.id, id)).toEqual([]);
    const changed = {
      ...contract,
      datasets: contract.datasets.map((dataset) => ({
        ...dataset,
        description: "Changed business model",
      })),
    };
    await saveDraftContract(env.id, changed, organisation.ownerId, id, current.revision);
    // The edit recomputes the active entry ids: the old proof is stale or superseded, never active.
    const stale = (await readDraftLedger(env.id, id)).filter((entry) =>
      /^semantics:M[34]:/.test(entry.logicalKey),
    );
    expect(stale.length).toBeGreaterThan(0);
    expect(stale.every((entry) => entry.status === "stale" || entry.status === "superseded")).toBe(
      true,
    );
  });
});
