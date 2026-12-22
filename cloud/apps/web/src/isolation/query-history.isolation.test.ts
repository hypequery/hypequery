import { beforeEach, afterEach, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { db } from "@/db";
import {
  semanticDrafts,
  deploymentDrafts,
  clickHouseConnections,
  encryptedSecrets,
} from "@/db/schema";
import { readDraft, SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import { readHistoryConsent } from "@/lib/clickhouse/query-history-store";
import {
  saveHistoryConsent,
  saveQueryHistory,
  authorizedHistoryContext,
} from "@/lib/semantic-draft/evidence/query-history";
import { analyseQueryHistoryRows } from "@hypequery/onboard-engine/query-history";
import {
  contract,
  seedOrganisation,
  purgeIsolationRows,
  type SeededOrganisation,
} from "./fixtures";
let org: SeededOrganisation;
const source = {
  host: "https://history.example.com",
  database: "analytics",
  databases: ["analytics"],
  username: "reader",
  verifiedAt: new Date("2026-10-24T12:00:00Z"),
};
async function cleanup() {
  await db
    .delete(clickHouseConnections)
    .where(like(clickHouseConnections.credentialsSecretId, "iso-history-%"));
  await purgeIsolationRows();
}
beforeEach(async () => {
  await cleanup();
  org = await seedOrganisation("history");
});
afterEach(cleanup);
async function seed() {
  const projectId = org.production.id;
  const id = randomUUID(),
    secret = `iso-history-${id}`;
  await db.insert(encryptedSecrets).values({
    id: secret,
    organizationId: org.organizationId,
    purpose: "clickhouse-credentials",
    iv: "iv",
    ciphertext: "not-read",
    authTag: "tag",
  });
  await db
    .insert(clickHouseConnections)
    .values({ projectId, ...source, credentialsSecretId: secret });
  await db.insert(deploymentDrafts).values({
    id,
    projectId,
    name: `history-${id}`,
    source: "chat",
    createdByUserId: org.ownerId,
  });
  await db.insert(semanticDrafts).values({
    projectId,
    deploymentDraftId: id,
    createdByUserId: org.ownerId,
    contract: contract("orders") as never,
    schema: {
      database: "analytics",
      truncated: false,
      tables: [
        {
          name: "orders",
          comment: "",
          supported: true,
          columns: [{ name: "id", type: "String", comment: "", supported: true }],
        },
      ],
    },
  });
  return (await readDraft(projectId, id))!;
}
function report(
  draft: Awaited<ReturnType<typeof seed>>,
  consent: Awaited<ReturnType<typeof readHistoryConsent>>,
) {
  return analyseQueryHistoryRows(draft.schema, consent, [
    {
      query: "SELECT id FROM orders WHERE id = 'safe-value'",
      actor_hash: "a".repeat(64),
      is_service: 0,
      // Relative to the real clock: the report keeps only the last 30 days.
      observed_at: new Date(Date.now() - 86_400_000).toISOString().slice(0, 19).replace("T", " "),
    },
  ]);
}
it("defaults enabled, binds reports to the exact connection and stores only sanitized observations", async () => {
  const draft = await seed();
  expect((await readHistoryConsent(draft.projectId, source)).enabled).toBe(true);
  expect((await readHistoryConsent(draft.projectId, null)).enabled).toBe(false);
  const consent = await saveHistoryConsent(draft.projectId, org.ownerId, source, 0, true, []);
  const observed = report(draft, consent);
  await saveQueryHistory(draft, observed, source, org.ownerId);
  const saved = (await readDraft(draft.projectId, draft.deploymentDraftId))!;
  expect(saved.revision).toBe(draft.revision + 1);
  expect(saved.schema.queryHistory?.scope.kept).toBe(1);
  expect(JSON.stringify(saved.schema.queryHistory)).not.toContain("safe-value");
  expect(await authorizedHistoryContext(org.organizationId, saved)).toMatchObject({
    evidence: "observed, not verified",
  });
  expect(await authorizedHistoryContext("other-organization", saved)).toBeUndefined();
  await db
    .update(clickHouseConnections)
    .set({ verifiedAt: new Date(source.verifiedAt.getTime() + 1000) })
    .where(eq(clickHouseConnections.projectId, draft.projectId));
  expect(
    (
      await readHistoryConsent(draft.projectId, {
        ...source,
        verifiedAt: new Date(source.verifiedAt.getTime() + 1000),
      })
    ).enabled,
  ).toBe(true);
  // A report from the earlier connection is never reused for the new one.
  expect(await authorizedHistoryContext(org.organizationId, saved)).toBeUndefined();
  await expect(saveQueryHistory(saved, observed, source, org.ownerId)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
});
it("disable atomically clears reports and rejects in-flight observations and stale policy writes", async () => {
  const draft = await seed();
  const consent = await saveHistoryConsent(draft.projectId, org.ownerId, source, 0, true, []);
  const observed = report(draft, consent);
  await saveQueryHistory(draft, observed, source, org.ownerId);
  const saved = (await readDraft(draft.projectId, draft.deploymentDraftId))!;
  await saveHistoryConsent(draft.projectId, org.ownerId, source, consent.revision, false, []);
  expect(
    (await readDraft(draft.projectId, draft.deploymentDraftId))?.schema.queryHistory,
  ).toBeUndefined();
  await expect(saveQueryHistory(saved, observed, source, org.ownerId)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  await expect(
    saveHistoryConsent(draft.projectId, org.ownerId, source, consent.revision, true, []),
  ).rejects.toBeInstanceOf(SemanticDraftConflictError);
  expect((await readHistoryConsent(draft.projectId, source)).enabled).toBe(false);
});
it("rejects evidence changes at the same model revision and cross-project writes", async () => {
  const draft = await seed();
  const consent = await saveHistoryConsent(draft.projectId, org.ownerId, source, 0, true, []);
  const observed = report(draft, consent);
  await db
    .update(semanticDrafts)
    .set({ schema: { ...draft.schema, truncated: true } })
    .where(eq(semanticDrafts.deploymentDraftId, draft.deploymentDraftId));
  await expect(saveQueryHistory(draft, observed, source, org.ownerId)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  await expect(
    saveQueryHistory({ ...draft, projectId: org.other.id }, observed, source, org.ownerId),
  ).rejects.toBeInstanceOf(SemanticDraftConflictError);
});
it("serializes concurrent consent updates with one winner", async () => {
  const draft = await seed();
  const consent = await saveHistoryConsent(draft.projectId, org.ownerId, source, 0, true, []);
  const settled = await Promise.allSettled([
    saveHistoryConsent(draft.projectId, org.ownerId, source, consent.revision, false, []),
    saveHistoryConsent(draft.projectId, org.ownerId, source, consent.revision, true, ["etl"]),
  ]);
  expect(settled.filter((item) => item.status === "fulfilled")).toHaveLength(1);
});
