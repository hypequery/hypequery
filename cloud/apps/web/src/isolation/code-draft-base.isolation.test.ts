import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import { db } from "@/db";
import { deploymentDrafts, projects, deploymentActivations } from "@/db/schema";
import { refreshCodeDraftBase, type CodeDraftBaseRefresh } from "@/lib/deployments/code-draft-base";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";
let org: SeededOrganisation;
let input: CodeDraftBaseRefresh;
beforeEach(async () => {
  await purgeIsolationRows();
  org = await seedOrganisation("code-base");
  const project = (await db.select().from(projects).where(eq(projects.id, org.production.id)))[0]!;
  const activation = (
    await db
      .select()
      .from(deploymentActivations)
      .where(eq(deploymentActivations.revision, org.production.revision))
  )[0]!;
  await db.update(projects).set({ managedBy: "code" }).where(eq(projects.id, project.id));
  input = {
    organizationId: org.organizationId,
    projectId: project.id,
    draftId: randomUUID(),
    expectedBaseRevision: "a".repeat(64),
    expectedPublishedRevision: project.currentRevision,
    expectedReleaseIdentity: activation.releaseIdentity,
  };
  await db.insert(deploymentDrafts).values({
    id: input.draftId,
    projectId: input.projectId,
    name: "revenue",
    source: "code",
    baseRevision: input.expectedBaseRevision,
    latestReleaseIdentity: input.expectedReleaseIdentity,
    createdByUserId: org.ownerId,
  });
});
afterEach(purgeIsolationRows);
it("advances only the acknowledged base, preserving the saved upload and active revision", async () => {
  expect(await refreshCodeDraftBase(input)).toBe(true);
  const draft = (
    await db.select().from(deploymentDrafts).where(eq(deploymentDrafts.id, input.draftId))
  )[0]!;
  expect(draft.baseRevision).toBe(input.expectedPublishedRevision);
  expect(draft.latestReleaseIdentity).toBe(input.expectedReleaseIdentity);
  expect(
    (await db.select().from(projects).where(eq(projects.id, input.projectId)))[0]!.currentRevision,
  ).toBe(input.expectedPublishedRevision);
  expect(await refreshCodeDraftBase(input)).toBe(false);
});
it.each([
  "organizationId",
  "projectId",
  "draftId",
  "expectedBaseRevision",
  "expectedPublishedRevision",
  "expectedReleaseIdentity",
] as const)("rejects a foreign or stale %s", async (field) => {
  expect(await refreshCodeDraftBase({ ...input, [field]: "foreign" })).toBe(false);
});
it.each(["chat", "archived"])("refuses a %s draft", async (state) => {
  await db
    .update(deploymentDrafts)
    .set(state === "chat" ? { source: "chat" } : { archivedAt: new Date() })
    .where(eq(deploymentDrafts.id, input.draftId));
  expect(await refreshCodeDraftBase(input)).toBe(false);
});
it("refuses a release pointer from a sibling project", async () => {
  const other = (
    await db
      .select()
      .from(deploymentActivations)
      .where(eq(deploymentActivations.revision, org.staging.revision))
  )[0]!;
  await db
    .update(deploymentDrafts)
    .set({ latestReleaseIdentity: other.releaseIdentity })
    .where(eq(deploymentDrafts.id, input.draftId));
  expect(
    await refreshCodeDraftBase({ ...input, expectedReleaseIdentity: other.releaseIdentity }),
  ).toBe(false);
});
it("supports an explicitly reviewed empty published base", async () => {
  await db.update(projects).set({ currentRevision: null }).where(eq(projects.id, input.projectId));
  expect(await refreshCodeDraftBase({ ...input, expectedPublishedRevision: null })).toBe(true);
});

it.each(["production", "upload"])(
  "refuses a concurrent %s change while waiting for the project lock",
  async (change) => {
    const blocker = new Client({ connectionString: process.env.ISOLATION_DATABASE_URL });
    await blocker.connect();
    await blocker.query("BEGIN");
    const blockerPid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0]
      .pid as number;
    await blocker.query("SELECT id FROM project WHERE id = $1 FOR UPDATE", [input.projectId]);
    const pending = refreshCodeDraftBase(input);
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
        const waiting = await blocker.query(
          "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
          [blockerPid],
        );
        blocked = waiting.rows.length > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      if (change === "production") {
        await blocker.query("UPDATE project SET current_revision = NULL WHERE id = $1", [
          input.projectId,
        ]);
      } else {
        const other = (
          await blocker.query(
            "SELECT release_identity FROM deployment_activation WHERE revision = $1",
            [org.staging.revision],
          )
        ).rows[0].release_identity as string;
        await blocker.query(
          "UPDATE deployment_draft SET latest_release_identity = $1 WHERE id = $2",
          [other, input.draftId],
        );
      }
      await blocker.query("COMMIT");
      expect(await pending).toBe(false);
    } finally {
      await blocker.query("ROLLBACK");
      await blocker.end();
      await pending;
    }
  },
);
