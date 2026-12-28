import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who sees a dashboard, by tag and group, against a real Postgres: the rule is
 * SQL (`lib/dashboards/access.ts`), so mocks can't test it. The plan is mocked
 * per test: enforcement must never ask about it.
 */

const plan = vi.hoisted(() => ({ enabled: true, reads: 0 }));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: async () => {
    plan.reads += 1;
    return plan.enabled;
  },
}));

import { and, eq, inArray, like } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, member, memberGroupMembers } from "@/db/schema";
import { addGroupMember, createGroup, grantTag, renameGroup } from "@/ee/dashboard-access/store";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { dashboardToolCallbacks } from "@/lib/dashboards/assistant";
import { handleDashboardsRequest } from "@/lib/dashboards/handler";
import {
  createDashboard,
  deleteDashboard,
  duplicateDashboard,
  listDashboardDocuments,
  listDashboards,
  readDashboard,
  saveDashboard,
  setDashboardShared,
} from "@/lib/dashboards/store";
import {
  addDashboardTag,
  createTag,
  deleteTag,
  listTags,
  removeDashboardTag,
  renameTag,
  revokeTagGrant,
  unrestrictTag,
} from "@/lib/dashboards/tag-store";
import { deleteGroup, readDashboardAccess, removeGroupMember } from "@/lib/dashboards/group-store";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

const DOCUMENT: AnalysisDocument = {
  version: 1,
  title: "Payroll",
  tiles: [
    {
      id: "t1",
      title: "Total",
      dataset: "orders",
      query: { dimensions: [], measures: ["revenue"] },
      chart: { type: "table" },
    },
  ],
  filters: [],
};

let acme: SeededOrganisation;
let globex: SeededOrganisation;
/** Acme's people: an Owner, an Admin, Ana (makes dashboards), Finn (in Finance) and Dev (in nothing). */
let admin: string;
let ana: string;
let finn: string;
let dev: string;
let counter = 0;
const unique = (name: string) => `${name} ${++counter}`;

const viewer = (userId: string) => ({ projectId: acme.production.id, userId });
const actor = (userId = acme.ownerId) => ({ organizationId: acme.organizationId, userId });
const membership = async (userId: string, organizationId = acme.organizationId) =>
  (
    await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
  )[0]!.id;

async function tag(name = unique("tag")) {
  const made = await createTag(actor(), name);
  if (typeof made === "string") throw new Error(made);
  return made.id;
}
async function group(...userIds: string[]) {
  const made = await createGroup(actor(), unique("group"));
  if (typeof made === "string") throw new Error(made);
  for (const userId of userIds)
    expect(await addGroupMember(actor(), made.id, await membership(userId))).toBe(true);
  return made.id;
}
/** Ana's dashboard, shared, with these tags. */
async function shared(...tagIds: string[]) {
  const made = await createDashboard(viewer(ana), DOCUMENT, "user");
  await setDashboardShared(viewer(ana), made.id, true);
  for (const tagId of tagIds) await addDashboardTag(viewer(ana), made.id, tagId);
  return made.id;
}
const sees = async (userId: string, dashboardId: string) => {
  const opened = (await readDashboard(viewer(userId), dashboardId)) !== null;
  const listed = (await listDashboards(viewer(userId))).some((item) => item.id === dashboardId);
  // List and open always agree.
  expect(listed).toBe(opened);
  return opened;
};
const tagsOn = async (userId: string, dashboardId: string) =>
  (await readDashboard(viewer(userId), dashboardId))?.tags.map((item) => item.id);

const ORIGIN = "http://localhost:3000";
/** The dashboards API as this member, with their live role. */
async function api(userId: string, role: string, method: string, path: string, body?: unknown) {
  const run = vi.fn(async () => ({ ok: true, rows: [] }));
  const response = await handleDashboardsRequest(
    new Request(`${ORIGIN}/api/dashboards/${path}`, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    path ? path.split("/") : [],
    {
      authorize: async () => ({
        userId,
        role,
        scope: { projectId: acme.production.id },
        target: acme.production.target,
      }),
      runQuery: () => run as never,
      tileCache: null,
    },
  );
  return { status: response.status, body: await response.text(), run };
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  [admin, ana, finn, dev] = await Promise.all([
    seedUser("acme-admin"),
    seedUser("acme-ana"),
    seedUser("acme-finn"),
    seedUser("acme-dev"),
  ]);
  await addMember(acme.organizationId, admin, "admin");
  for (const userId of [ana, finn, dev]) await addMember(acme.organizationId, userId, "member");
});
afterAll(purgeIsolationRows);
beforeEach(() => {
  plan.enabled = true;
  plan.reads = 0;
});

describe("tags", () => {
  it("are shown on a dashboard and change nothing about who sees it", async () => {
    const finance = await tag("Finance");
    const id = await shared(finance);
    expect(await sees(dev, id)).toBe(true);
    expect((await listDashboards(viewer(dev))).find((item) => item.id === id)?.tags).toEqual([
      { id: finance, name: "Finance", restricted: false },
    ]);
    // Its owner takes an open tag off.
    await removeDashboardTag(viewer(ana), id, finance);
    expect(await tagsOn(ana, id)).toEqual([]);
  });

  it("have one name each, whatever its case, and can't be taken from another organisation", async () => {
    const name = unique("Sales");
    const sales = await tag(name);
    expect(await createTag(actor(ana), name.toUpperCase())).toBe("taken");
    const theirs = { organizationId: globex.organizationId, userId: globex.ownerId };
    expect(await createTag(theirs, name)).toMatchObject({ name });
    // Another organisation's tag can't be renamed, deleted, opened, limited or put on a dashboard.
    expect(await renameTag(theirs, sales, "x")).toBeNull();
    expect(await deleteTag(theirs, sales)).toBeNull();
    expect(await grantTag(theirs, sales, await group())).toBe(false);
    const board = await createDashboard(
      { projectId: globex.production.id, userId: globex.ownerId },
      DOCUMENT,
      "user",
    );
    await addDashboardTag(
      { projectId: globex.production.id, userId: globex.ownerId },
      board.id,
      sales,
    );
    expect(
      (await readDashboard({ projectId: globex.production.id, userId: globex.ownerId }, board.id))
        ?.tags,
    ).toEqual([]);
    expect((await listTags(theirs)).map((item) => item.id)).not.toContain(sales);
  });

  it("are changed by the dashboard's owner, or an Owner or Admin once it is shared", async () => {
    const finance = await tag();
    const id = await shared();
    await addDashboardTag(viewer(dev), id, finance);
    expect(await tagsOn(ana, id)).toEqual([]);
    await addDashboardTag(viewer(admin), id, finance);
    expect(await tagsOn(ana, id)).toEqual([finance]);
    await removeDashboardTag(viewer(dev), id, finance);
    expect(await tagsOn(ana, id)).toEqual([finance]);
    // A private dashboard is out of an Admin's reach.
    const secret = await createDashboard(viewer(ana), DOCUMENT, "user");
    await addDashboardTag(viewer(admin), secret.id, finance);
    expect(await tagsOn(ana, secret.id)).toEqual([]);
  });
});

describe("a tag limited to a group", () => {
  it("leaves shared dashboards to its groups, their owner, Owners and Admins", async () => {
    const finance = await tag();
    const id = await shared(finance);
    const untagged = await shared();
    expect(await grantTag(actor(), finance, await group(finn))).toBe(true);
    expect(await sees(finn, id)).toBe(true);
    expect(await sees(ana, id)).toBe(true);
    expect(await sees(acme.ownerId, id)).toBe(true);
    expect(await sees(admin, id)).toBe(true);
    expect(await sees(dev, id)).toBe(false);
    // A dashboard with no limited tag is as before.
    expect(await sees(dev, untagged)).toBe(true);
    // Being in the group doesn't open a private dashboard, nor does being an Admin.
    await setDashboardShared(viewer(ana), id, false);
    for (const userId of [finn, admin, acme.ownerId]) expect(await sees(userId, id)).toBe(false);
  });

  it("opens to any one of its groups", async () => {
    const finance = await tag();
    const id = await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    await grantTag(actor(), finance, await group(dev));
    expect(await sees(finn, id)).toBe(true);
    expect(await sees(dev, id)).toBe(true);
  });

  it("needs access to every limited tag, so adding a tag never lets more people in", async () => {
    const [finance, board] = [await tag(), await tag()];
    await grantTag(actor(), finance, await group(finn, dev));
    await grantTag(actor(), board, await group(dev));
    const id = await shared(finance);
    expect(await sees(finn, id)).toBe(true);
    // Ana doesn't know this tag, so an Admin puts it on.
    await addDashboardTag(viewer(ana), id, board);
    expect(await sees(finn, id)).toBe(true);
    await addDashboardTag(viewer(admin), id, board);
    // Finn has Finance but not Board; Ana, its owner, has neither.
    expect(await sees(finn, id)).toBe(false);
    expect(await sees(dev, id)).toBe(true);
    expect(await sees(ana, id)).toBe(true);
    // An open tag beside them changes nothing.
    await addDashboardTag(viewer(ana), id, await tag());
    expect(await sees(finn, id)).toBe(false);
  });

  it("can't be taken off by the dashboard's owner, only by an Owner or Admin", async () => {
    const finance = await tag();
    const id = await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    const refused = await api(ana, "member", "DELETE", `${id}/tags/${finance}`);
    expect(refused.status).toBe(403);
    expect(refused.body).toContain("Only an Owner or Admin");
    expect(await sees(dev, id)).toBe(false);
    // Saving and restoring versions don't touch tags.
    await saveDashboard(viewer(ana), id, { ...DOCUMENT, title: "New" }, 1, "user");
    expect(await tagsOn(ana, id)).toEqual([finance]);
    // A caller claiming a role it doesn't have is refused by the store too.
    expect((await api(ana, "admin", "DELETE", `${id}/tags/${finance}`)).status).toBe(403);
    expect((await api(admin, "admin", "DELETE", `${id}/tags/${finance}`)).status).toBe(200);
    expect(await sees(dev, id)).toBe(true);
  });

  it("stays on a copy, so sharing one can't get round it", async () => {
    const finance = await tag();
    const id = await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    const copy = (await duplicateDashboard(viewer(finn), id))!;
    expect(copy.tags.map((item) => item.id)).toEqual([finance]);
    await setDashboardShared(viewer(finn), copy.id, true);
    await removeDashboardTag(viewer(finn), copy.id, finance);
    expect(await sees(dev, copy.id)).toBe(false);
    expect(await duplicateDashboard(viewer(dev), id)).toBeNull();
  });

  it("is hidden by name from members it isn't open to, unless it is on their dashboard", async () => {
    const name = unique("Redundancies");
    const secret = await tag(name);
    const id = await shared(secret);
    await grantTag(actor(), secret, await group(finn));
    const known = async (userId: string) =>
      (await listTags(actor(userId))).some((item) => item.id === secret);
    expect(await known(finn)).toBe(true);
    expect(await known(ana)).toBe(true);
    expect(await known(admin)).toBe(true);
    expect(await known(dev)).toBe(false);
    // So Dev can't put it on a dashboard either, and can't tell why.
    const devs = await createDashboard(viewer(dev), DOCUMENT, "user");
    const unknown = await api(dev, "member", "POST", `${devs.id}/tags`, { tagId: secret });
    const missing = await api(dev, "member", "POST", `${devs.id}/tags`, {
      tagId: crypto.randomUUID(),
    });
    expect([unknown.status, unknown.body]).toEqual([missing.status, missing.body]);
    expect(id).toBeTruthy();
  });

  it("may be put on by an author outside its groups, who still sees their own dashboard", async () => {
    const finance = await tag();
    // Ana knows it from another dashboard of hers.
    await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    const id = await shared();
    expect((await api(ana, "member", "POST", `${id}/tags`, { tagId: finance })).status).toBe(200);
    expect(await sees(ana, id)).toBe(true);
    expect(await sees(finn, id)).toBe(true);
    expect(await sees(dev, id)).toBe(false);
  });

  it("gives someone without access the same answer as a missing dashboard, on every path", async () => {
    const finance = await tag();
    const id = await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    const missing = crypto.randomUUID();
    const query = { view: { filters: [] } };
    const paths: [string, string, unknown?][] = [
      ["GET", ""],
      ["GET", "/view"],
      ["GET", "/versions"],
      ["GET", "/versions/1"],
      ["PUT", "", { document: DOCUMENT, expectedRevision: 1 }],
      ["DELETE", ""],
      ["POST", "/share"],
      ["DELETE", "/share"],
      ["POST", "/duplicate"],
      ["POST", "/restore", { revision: 1, expectedRevision: 1 }],
      ["POST", "/tiles/t1/query", query],
      ["POST", "/tiles/t1/export", { format: "csv" }],
      ["POST", "/event-tiles/t1/query", {}],
      ["POST", "/tags", { tagId: finance }],
      ["DELETE", `/tags/${finance}`],
    ];
    for (const [method, path, body] of paths) {
      const hidden = await api(dev, "member", method, `${id}${path}`, body);
      const none = await api(dev, "member", method, `${missing}${path}`, body);
      expect([method, path, hidden.status, hidden.body]).toEqual([method, path, 404, none.body]);
      expect(none.status).toBe(404);
      expect(hidden.run).not.toHaveBeenCalled();
    }
    // The same paths reach it for a member of the group.
    expect((await api(finn, "member", "GET", id)).status).toBe(200);
    expect((await api(finn, "member", "POST", `${id}/tiles/t1/query`, query)).status).not.toBe(404);
    expect((await api(dev, "member", "GET", "")).body).not.toContain(id);
    // Moderation goes through the same rule: a claimed role isn't enough.
    expect(await deleteDashboard(viewer(dev), id, { moderate: true })).toBe(false);
  });

  it("is kept from the assistant, and only counted in publish checks", async () => {
    const finance = await tag();
    const id = await shared(finance);
    await grantTag(actor(), finance, await group(finn));
    // The assistant reads the member's own dashboards only, limited or not.
    for (const userId of [dev, finn]) {
      const { callbacks } = dashboardToolCallbacks({
        scope: { projectId: acme.production.id },
        userId,
        readContract: async () => null,
        allCustomers: true,
      });
      expect(JSON.stringify(await callbacks.list())).not.toContain(id);
      expect(await callbacks.get(id)).toBeNull();
    }
    const visible = async (userId: string) =>
      (await listDashboardDocuments(viewer(userId))).find((item) => item.id === id)?.visible;
    expect(await visible(dev)).toBe(false);
    expect(await visible(finn)).toBe(true);
    expect(await visible(admin)).toBe(true);
  });
});

describe("changing tags and groups", () => {
  async function limited() {
    const finance = await tag();
    const groupId = await group(finn);
    const id = await shared(finance);
    await grantTag(actor(), finance, groupId);
    return { finance, groupId, id };
  }

  it("never opens a dashboard by deleting a group or taking away its last grant", async () => {
    const one = await limited();
    expect(await deleteGroup(actor(), one.groupId)).toBe(true);
    const two = await limited();
    expect(await revokeTagGrant(actor(), two.finance, two.groupId)).toBe(true);
    for (const { finance, id } of [one, two]) {
      expect(await sees(finn, id)).toBe(false);
      expect(await sees(dev, id)).toBe(false);
      expect(await sees(ana, id)).toBe(true);
      expect(await sees(admin, id)).toBe(true);
      expect(
        (await readDashboardAccess(acme.organizationId)).tags.find((item) => item.id === finance),
      ).toMatchObject({ restricted: true, groups: [] });
    }
  });

  it("refuses to delete a limited tag until it is opened on purpose", async () => {
    const { finance, id } = await limited();
    expect(await deleteTag(actor(), finance)).toBe("restricted");
    expect(await sees(dev, id)).toBe(false);
    expect(await unrestrictTag(actor(), finance)).toBe(true);
    expect(await unrestrictTag(actor(), finance)).toBe(false);
    expect(await sees(dev, id)).toBe(true);
    // Limiting it again starts with no old groups.
    await grantTag(actor(), finance, await group(dev));
    expect(await sees(finn, id)).toBe(false);
    await unrestrictTag(actor(), finance);
    expect(await deleteTag(actor(), finance)).toBe("deleted");
    expect(await tagsOn(ana, id)).toEqual([]);
  });

  it("keeps access through a rename", async () => {
    const { finance, groupId, id } = await limited();
    expect(await renameTag(actor(), finance, unique("Renamed"))).toBe("renamed");
    expect(await renameGroup(actor(), groupId, unique("Renamed"))).toBe("renamed");
    expect(await sees(finn, id)).toBe(true);
    expect(await sees(dev, id)).toBe(false);
  });

  it("follows a member's role and membership as they are now", async () => {
    const { finance, groupId, id } = await limited();
    const memberId = await membership(finn);
    expect(await removeGroupMember(actor(), groupId, memberId)).toBe(true);
    expect(await sees(finn, id)).toBe(false);
    await addGroupMember(actor(), groupId, memberId);
    // Leaving ends the group membership; coming back doesn't restore it.
    await db.delete(member).where(eq(member.id, memberId));
    expect(
      await db.select().from(memberGroupMembers).where(eq(memberGroupMembers.memberId, memberId)),
    ).toEqual([]);
    expect(await sees(finn, id)).toBe(false);
    await addMember(acme.organizationId, finn, "member");
    expect(await sees(finn, id)).toBe(false);
    // An Admin made a Developer stops seeing it.
    await db
      .update(member)
      .set({ role: "member" })
      .where(eq(member.id, await membership(admin)));
    expect(await sees(admin, id)).toBe(false);
    await db
      .update(member)
      .set({ role: "admin" })
      .where(eq(member.id, await membership(admin)));
    expect(finance).toBeTruthy();
  });

  it("stays in one organisation", async () => {
    const { finance, groupId, id } = await limited();
    const theirs = { organizationId: globex.organizationId, userId: globex.ownerId };
    const outsider = await membership(globex.ownerId, globex.organizationId);
    expect(await addGroupMember(actor(), groupId, outsider)).toBe(false);
    expect(await addGroupMember(theirs, groupId, outsider)).toBe(false);
    expect(await renameGroup(theirs, groupId, "x")).toBeNull();
    expect(await deleteGroup(theirs, groupId)).toBe(false);
    expect(await removeGroupMember(theirs, groupId, await membership(finn))).toBe(false);
    expect(await revokeTagGrant(theirs, finance, groupId)).toBe(false);
    expect(await unrestrictTag(theirs, finance)).toBe(false);
    expect(await sees(finn, id)).toBe(true);
    // An Owner of another organisation manages nothing here, even with this project's id.
    expect(await readDashboard(viewer(globex.ownerId), id)).toBeNull();
  });

  it("never asks about the plan to enforce or undo a limit", async () => {
    const { finance, groupId, id } = await limited();
    plan.enabled = false;
    plan.reads = 0;
    expect(await sees(dev, id)).toBe(false);
    expect(await sees(finn, id)).toBe(true);
    await removeDashboardTag(viewer(ana), id, finance);
    expect(await sees(dev, id)).toBe(false);
    await revokeTagGrant(actor(), finance, groupId);
    await unrestrictTag(actor(), finance);
    expect(await sees(dev, id)).toBe(true);
    expect(plan.reads).toBe(0);
  });

  it("records every group, membership and grant change once, and nothing for a change that did nothing", async () => {
    await db.delete(auditEvents).where(eq(auditEvents.organizationId, acme.organizationId));
    const { finance, groupId, id } = await limited();
    const finnsId = await membership(finn);
    await addGroupMember(actor(), groupId, finnsId); // Already in it.
    await grantTag(actor(), finance, groupId); // Already granted.
    await renameGroup(actor(), groupId, unique("Finance"));
    await renameTag(actor(), finance, unique("Money"));
    const later = await shared();
    await addDashboardTag(viewer(ana), later, finance);
    await addDashboardTag(viewer(ana), later, finance);
    await removeDashboardTag(viewer(ana), later, finance); // Refused.
    await removeDashboardTag(viewer(admin), later, finance);
    await removeGroupMember(actor(), groupId, finnsId);
    await removeGroupMember(actor(), groupId, finnsId);
    await revokeTagGrant(actor(), finance, groupId);
    await grantTag(actor(), finance, groupId);
    await deleteGroup(actor(), groupId);
    await unrestrictTag(actor(), finance);
    await deleteTag(actor(), finance);
    const events = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, acme.organizationId));
    expect(events.map((item) => item.action).sort()).toEqual(
      [
        "dashboard.restricted_tag_added",
        "dashboard.restricted_tag_removed",
        "dashboard_tag.deleted",
        "dashboard_tag.grant_revoked",
        "dashboard_tag.granted",
        "dashboard_tag.granted",
        "dashboard_tag.renamed",
        "dashboard_tag.unrestricted",
        "member_group.created",
        "member_group.deleted",
        "member_group.member_added",
        "member_group.member_removed",
        "member_group.renamed",
      ].sort(),
    );
    const find = (action: string) => events.find((item) => item.action === action)!;
    expect(find("dashboard.restricted_tag_removed")).toMatchObject({
      actorUserId: admin,
      targetId: later,
      projectId: acme.production.id,
    });
    expect(find("member_group.deleted").metadata.tags).toHaveLength(1);
    expect(find("member_group.member_added").metadata).toMatchObject({ userId: finn });
    expect(id).toBeTruthy();
  });
});

it("cleans up with the organisation", async () => {
  // Restricted tags, groups and links all go with it; nothing blocks the delete.
  const doomed = await seedOrganisation("doomed");
  const boss = { organizationId: doomed.organizationId, userId: doomed.ownerId };
  const made = (await createTag(boss, "T")) as { id: string };
  const crew = (await createGroup(boss, "G")) as { id: string };
  await grantTag(boss, made.id, crew.id);
  const board = await createDashboard(
    { projectId: doomed.production.id, userId: doomed.ownerId },
    DOCUMENT,
    "user",
  );
  await addDashboardTag(
    { projectId: doomed.production.id, userId: doomed.ownerId },
    board.id,
    made.id,
  );
  const { organization } = await import("@/db/schema");
  await db.delete(organization).where(inArray(organization.id, [doomed.organizationId]));
  expect(
    await db.select().from(organization).where(like(organization.id, doomed.organizationId)),
  ).toEqual([]);
});
