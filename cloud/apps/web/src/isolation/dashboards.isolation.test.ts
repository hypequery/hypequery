import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The app's dashboards against a real Postgres. The create and
 * save statements are raw SQL, which the handler tests mock away; a
 * rename once left `project_id` twice in the insert and every create failed.
 * Ownership is enforced in the queries themselves (decision 0022 §5), so a
 * private dashboard must stay out of reach of every other member here too.
 */

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { cloudDashboards } from "@/db/schema";
import type { AnalysisDocument } from "@/lib/analyses/document";
import {
  countDashboards,
  createDashboard,
  deleteDashboard,
  duplicateDashboard,
  listDashboards,
  listDashboardVersions,
  readDashboard,
  readDashboardVersion,
  saveDashboard,
  setDashboardHomeThread,
  setDashboardShared,
} from "@/lib/dashboards/store";
import { createPublishedThread, deleteThread } from "@/lib/assistant/threads";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

const DOCUMENT: AnalysisDocument = {
  version: 1,
  title: "Weekly revenue",
  tiles: [],
  filters: [],
};

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let samId: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  samId = await seedUser("acme-sam");
  await addMember(acme.organizationId, samId, "member");
});
afterAll(purgeIsolationRows);

describe("the app's dashboards", () => {
  it("creates a dashboard with its first version, visible only in its project", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const created = await createDashboard(owner, DOCUMENT, "user");
    expect(created).toMatchObject({ revision: 1, document: DOCUMENT, mine: true, shared: false });
    expect((await listDashboardVersions(owner, created.id)).map((v) => v.revision)).toEqual([1]);

    // Shared, so only the project boundary keeps it from these readers.
    await setDashboardShared(owner, created.id, true);
    expect(
      await readDashboard({ projectId: acme.staging.id, userId: acme.ownerId }, created.id),
    ).toBeNull();
    expect(
      await readDashboard({ projectId: globex.production.id, userId: globex.ownerId }, created.id),
    ).toBeNull();
    expect(
      await listDashboards({ projectId: globex.production.id, userId: globex.ownerId }),
    ).toEqual([]);
  });

  it("saves a revision with its history, and refuses a stale one", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const created = await createDashboard(owner, DOCUMENT, "assistant");
    const renamed = { ...DOCUMENT, title: "Revenue by week" };
    const saved = await saveDashboard(owner, created.id, renamed, 1, "user");
    expect(saved).toMatchObject({ revision: 2, document: renamed });
    expect(await saveDashboard(owner, created.id, DOCUMENT, 1, "user")).toBe("stale");
    expect((await listDashboardVersions(owner, created.id)).map((v) => v.revision)).toEqual([2, 1]);
  });

  it("keeps a private dashboard to its owner, and a shared one read-only to the project", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const sam = { projectId: acme.production.id, userId: samId };
    const created = await createDashboard(owner, { ...DOCUMENT, title: "Private board" }, "user");

    // Private: Sam can't list, open, change, share, duplicate or delete it.
    expect((await listDashboards(sam)).map((d) => d.id)).not.toContain(created.id);
    expect(await readDashboard(sam, created.id)).toBeNull();
    expect(await saveDashboard(sam, created.id, DOCUMENT, 1, "user")).toBeNull();
    expect(await setDashboardShared(sam, created.id, true)).toBeNull();
    expect(await duplicateDashboard(sam, created.id)).toBeNull();
    expect(await deleteDashboard(sam, created.id)).toBe(false);
    expect(await deleteDashboard(sam, created.id, { moderate: true })).toBe(false);
    expect(await listDashboardVersions(sam, created.id)).toEqual([]);
    expect(await readDashboardVersion(sam, created.id, 1)).toBeNull();

    // Shared: Sam sees and opens it, but still can't change it or its sharing.
    const shared = await setDashboardShared(owner, created.id, true);
    expect(shared).toMatchObject({ mine: true, shared: true });
    const listed = (await listDashboards(sam)).find((d) => d.id === created.id);
    expect(listed).toMatchObject({ mine: false, shared: true, createdBy: { id: acme.ownerId } });
    expect(await readDashboard(sam, created.id)).toMatchObject({ mine: false, shared: true });
    expect(await saveDashboard(sam, created.id, DOCUMENT, 1, "user")).toBeNull();
    expect(await setDashboardShared(sam, created.id, false)).toBeNull();
    expect(await deleteDashboard(sam, created.id)).toBe(false);
    expect(await listDashboardVersions(sam, created.id)).toEqual([]);
    expect(await readDashboard(owner, created.id)).toMatchObject({
      revision: 1,
      title: "Private board",
    });

    // Stopping sharing takes it away again.
    await setDashboardShared(owner, created.id, false);
    expect(await readDashboard(sam, created.id)).toBeNull();
  });

  it("duplicates a shared dashboard into the viewer's own private copy", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const sam = { projectId: acme.production.id, userId: samId };
    const original = await createDashboard(owner, { ...DOCUMENT, title: "Team KPIs" }, "user");
    await saveDashboard(owner, original.id, { ...DOCUMENT, title: "Team KPIs" }, 1, "user");
    await setDashboardShared(owner, original.id, true);

    const copy = await duplicateDashboard(sam, original.id);
    expect(copy).toMatchObject({
      title: "Team KPIs (copy)",
      revision: 1,
      mine: true,
      shared: false,
      createdBy: { id: samId },
    });
    expect((await listDashboardVersions(sam, copy!.id)).map((v) => v.revision)).toEqual([1]);
    // The copy is Sam's and private: the original's owner can't see it.
    expect(await readDashboard(owner, copy!.id)).toBeNull();
    const renamed = { ...copy!.document, title: "Sam's KPIs" };
    expect(await saveDashboard(sam, copy!.id, renamed, 1, "user")).toMatchObject({ revision: 2 });
    expect((await readDashboard(owner, original.id))?.title).toBe("Team KPIs");
  });

  it("lets an Admin delete a shared dashboard only through moderation", async () => {
    const sam = { projectId: acme.production.id, userId: samId };
    const admin = { projectId: acme.production.id, userId: acme.ownerId };
    const created = await createDashboard(sam, { ...DOCUMENT, title: "Sam's board" }, "user");
    await setDashboardShared(sam, created.id, true);
    expect(await deleteDashboard(admin, created.id)).toBe(false);
    expect(await deleteDashboard(admin, created.id, { moderate: true })).toBe(true);
    expect(await readDashboard(sam, created.id)).toBeNull();
  });

  it("links a dashboard to its owner's chat only, shows it to no one else, and forgets a deleted chat", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const sam = { projectId: acme.production.id, userId: samId };
    const created = await createDashboard(owner, { ...DOCUMENT, title: "Linked" }, "assistant");
    const chat = await createPublishedThread(owner, "Build me an MRR dashboard");
    const samsChat = await createPublishedThread(sam, "Sam's question");
    // Someone else's chat, or someone else's dashboard, is never linked.
    expect(await setDashboardHomeThread(owner, created.id, samsChat)).toBe(false);
    expect(await setDashboardHomeThread(sam, created.id, samsChat)).toBe(false);
    expect(await setDashboardHomeThread(owner, created.id, chat)).toBe(true);
    expect((await readDashboard(owner, created.id))?.homeThreadId).toBe(chat);
    await setDashboardShared(owner, created.id, true);
    expect((await readDashboard(sam, created.id))?.homeThreadId).toBeNull();
    await deleteThread(owner, chat);
    expect((await readDashboard(owner, created.id))?.homeThreadId).toBeNull();
  });

  it("doesn't count a private dashboard whose creator was deleted toward the cap", async () => {
    const owner = { projectId: acme.staging.id, userId: acme.ownerId };
    const before = await countDashboards(owner);
    const orphan = await createDashboard(owner, DOCUMENT, "user");
    const sharedOrphan = await createDashboard(owner, DOCUMENT, "user");
    await setDashboardShared(owner, sharedOrphan.id, true);
    expect(await countDashboards(owner)).toBe(before + 2);
    // What deleting the creator does (created_by_user_id ON DELETE SET NULL).
    await db
      .update(cloudDashboards)
      .set({ createdByUserId: null })
      .where(eq(cloudDashboards.projectId, owner.projectId));
    // The private one is out of everyone's reach; the shared one is still listed.
    expect(await readDashboard(owner, orphan.id)).toBeNull();
    expect(await countDashboards(owner)).toBe((await listDashboards(owner)).length);
  });

  it("keeps the first share time when a dashboard is shared again", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const created = await createDashboard(owner, DOCUMENT, "user");
    const first = (await setDashboardShared(owner, created.id, true))!.sharedAt;
    const again = (await setDashboardShared(owner, created.id, true))!.sharedAt;
    expect(again).toEqual(first);
  });
});
