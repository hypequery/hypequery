import { beforeEach, afterEach, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  semanticDrafts,
  deploymentDrafts,
  clickHouseConnections,
  encryptedSecrets,
  onboardingRuns,
  member,
  onboardingEntries,
} from "@/db/schema";
import { readDraft, SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import { saveHistoryConsent } from "@/lib/semantic-draft/evidence/query-history";
import {
  prepareRun,
  changeRun,
  commitRunCell,
  readRun,
  cancelRun,
} from "@/lib/semantic-draft/runs/store";
import type { RunState } from "@/lib/semantic-draft/runs/state";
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
async function running() {
  const draft = await seed();
  const state = await prepareRun(draft, org.ownerId, source, 0);
  const claimed: RunState = {
    ...state,
    status: "running",
    lease: randomUUID(),
    leaseUntil: new Date(Date.now() + 90_000).toISOString(),
  };
  expect(await changeRun(draft.projectId, draft.deploymentDraftId, state, claimed)).toBe(true);
  const next: RunState = {
    ...claimed,
    revision: draft.revision + 1,
    cells: claimed.cells.map((c, i) => (i === 0 ? { ...c, status: "observed", attempts: 1 } : c)),
  };
  return { draft, state: claimed, next };
}
it("persists a checkpoint and draft revision together; only one lease can claim a run", async () => {
  const { draft, state, next } = await running();
  const claims = await Promise.all([
    changeRun(draft.projectId, draft.deploymentDraftId, state, { ...state, lease: "a" }),
    changeRun(draft.projectId, draft.deploymentDraftId, state, { ...state, lease: "b" }),
  ]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const claimed = (await readRun(draft.projectId, draft.deploymentDraftId))!;
  await commitRunCell(draft, source, claimed, { ...next, lease: claimed.lease }, draft.schema);
  expect((await readDraft(draft.projectId, draft.deploymentDraftId))!.revision).toBe(
    draft.revision + 1,
  );
  expect((await readRun(draft.projectId, draft.deploymentDraftId))!.cells[0]!.status).toBe(
    "observed",
  );
});
it("cancellation and expired leases cannot commit evidence or change the draft", async () => {
  const { draft, state, next } = await running();
  await cancelRun(draft.projectId, draft.deploymentDraftId, state.id);
  await expect(commitRunCell(draft, source, state, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  expect((await readRun(draft.projectId, draft.deploymentDraftId))!.status).toBe("cancelled");
  expect((await readDraft(draft.projectId, draft.deploymentDraftId))!.revision).toBe(
    draft.revision,
  );
  const expired = { ...state, leaseUntil: new Date(Date.now() - 1000).toISOString() };
  await db
    .update(onboardingRuns)
    .set({ state: expired })
    .where(eq(onboardingRuns.draftId, draft.deploymentDraftId));
  await expect(commitRunCell(draft, source, expired, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
});
it("consent and connection changes reject checkpoints without advancing progress", async () => {
  const { draft, state, next } = await running();
  await saveHistoryConsent(draft.projectId, org.ownerId, source, 0, true, []);
  await expect(commitRunCell(draft, source, state, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  expect((await readRun(draft.projectId, draft.deploymentDraftId))!.revision).toBe(draft.revision);
  await db
    .update(clickHouseConnections)
    .set({ username: "changed" })
    .where(eq(clickHouseConnections.projectId, draft.projectId));
  await expect(prepareRun(draft, org.ownerId, source, 1)).rejects.toThrow();
});
it("revoked permissions and same-revision schema edits reject the entire checkpoint", async () => {
  const { draft, state, next } = await running();
  await db.update(member).set({ role: "viewer" }).where(eq(member.userId, org.ownerId));
  await expect(commitRunCell(draft, source, state, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  await db.update(member).set({ role: "owner" }).where(eq(member.userId, org.ownerId));
  await db
    .update(semanticDrafts)
    .set({ schema: { ...draft.schema, truncated: true } })
    .where(eq(semanticDrafts.deploymentDraftId, draft.deploymentDraftId));
  await expect(commitRunCell(draft, source, state, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
  expect((await readRun(draft.projectId, draft.deploymentDraftId))!.revision).toBe(draft.revision);
});
it("cross-project and archived draft checkpoints cannot write", async () => {
  const { draft, state, next } = await running();
  await expect(
    commitRunCell({ ...draft, projectId: org.other.id }, source, state, next, draft.schema),
  ).rejects.toBeInstanceOf(SemanticDraftConflictError);
  await db
    .update(deploymentDrafts)
    .set({ archivedAt: new Date() })
    .where(eq(deploymentDrafts.id, draft.deploymentDraftId));
  await expect(commitRunCell(draft, source, state, next, draft.schema)).rejects.toBeInstanceOf(
    SemanticDraftConflictError,
  );
});
it("a failed ledger insert rolls back both the run and working-copy write", async () => {
  const { draft, state, next } = await running();
  // The disposable isolation database injects a database-level error after the run UPDATE.
  await db.execute(
    sql`CREATE FUNCTION reject_run_ledger() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''injected checkpoint failure''; END'`,
  );
  await db.execute(
    sql`CREATE TRIGGER reject_run_ledger BEFORE INSERT ON onboarding_entry FOR EACH ROW EXECUTE FUNCTION reject_run_ledger()`,
  );
  try {
    const schema = {
      ...draft.schema,
      grainChecks: [
        {
          id: "G2",
          table: "orders",
          status: "finding",
          summary: "Duplicate records",
          reason: "Sampled",
          checkedAt: new Date().toISOString(),
          scope: { kind: "bounded-rows", maxRows: 100 },
          applicable: true,
        },
      ],
    };
    await expect(commitRunCell(draft, source, state, next, schema as never)).rejects.toMatchObject({
      cause: expect.objectContaining({ message: "injected checkpoint failure" }),
    });
    expect((await readRun(draft.projectId, draft.deploymentDraftId))!.revision).toBe(
      draft.revision,
    );
    expect((await readDraft(draft.projectId, draft.deploymentDraftId))!.revision).toBe(
      draft.revision,
    );
    expect(
      await db
        .select()
        .from(onboardingEntries)
        .where(eq(onboardingEntries.draftId, draft.deploymentDraftId)),
    ).toEqual([]);
  } finally {
    await db.execute(sql`DROP TRIGGER reject_run_ledger ON onboarding_entry`);
    await db.execute(sql`DROP FUNCTION reject_run_ledger()`);
  }
});
it("resume retains completed checkpoints while a fresh start reruns skipped checks", async () => {
  const draft = await seed();
  const state = await prepareRun(draft, org.ownerId, source, 0);
  const completed: RunState = {
    ...state,
    status: "completed",
    cells: state.cells.map((cell) => ({ ...cell, status: "skipped" })),
  };
  expect(await changeRun(draft.projectId, draft.deploymentDraftId, state, completed)).toBe(true);
  const resumed = await prepareRun(draft, org.ownerId, source, 0, "resume");
  expect(resumed.id).toBe(state.id);
  expect(resumed.status).toBe("completed");
  const fresh = await prepareRun(draft, org.ownerId, source, 0, "start");
  expect(fresh.id).not.toBe(state.id);
  expect(fresh.status).toBe("queued");
  expect(fresh.cells.every((cell) => cell.status === "pending" && cell.attempts === 0)).toBe(true);
});
