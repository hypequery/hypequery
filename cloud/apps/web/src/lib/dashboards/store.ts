import { and, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import { assistantThreads, cloudDashboards, cloudDashboardVersions } from "@/db/schema";
import { copySuffixTitle } from "@/lib/analyses/copy-title";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { inScope, ownedBy, visibleTo, type DashboardScope, type DashboardViewer } from "./access";
import type { DashboardTag } from "./tags";
import { withTileCompares } from "@hypequery/embed/internal/dashboard-lib/tile-query";

export type { DashboardScope, DashboardViewer };

export type DashboardAuthor = "user" | "assistant";

/** Per project: a team's working set, not an archive. */
export const MAX_DASHBOARDS_PER_PROJECT = 500;
/** Older revisions are pruned on save past this many. */
export const MAX_VERSIONS_PER_DASHBOARD = 100;

const creator = alias(user, "dashboard_creator");
const editor = alias(user, "dashboard_editor");

/** The dashboard's tags. Whoever may open it may see every tag on it. */
const tagsOf = sql<DashboardTag[]>`coalesce((
  SELECT jsonb_agg(
    jsonb_build_object('id', tag.id, 'name', tag.name, 'restricted', tag.restricted_at IS NOT NULL)
    ORDER BY lower(tag.name)
  )
  FROM cloud_dashboard_tag tagged JOIN dashboard_tag tag ON tag.id = tagged.tag_id
  WHERE tagged.dashboard_id = ${cloudDashboards.id}
), '[]'::jsonb)`;

const person = (row: { id: string | null; name: string | null }) =>
  row.id ? { id: row.id, name: row.name ?? "" } : null;

/** Whether the viewer owns the dashboard, and whether it is shared with the project. */
const access = (
  viewer: DashboardViewer,
  row: { createdById: string | null; sharedAt: Date | null },
) => ({
  mine: row.createdById !== null && row.createdById === viewer.userId,
  shared: row.sharedAt !== null,
  sharedAt: row.sharedAt === null ? null : new Date(row.sharedAt),
});

/**
 * Every dashboard in the project that someone can still open, private ones
 * included: the cap is per project. A private dashboard whose creator was
 * deleted (`created_by_user_id` set null) is out of everyone's reach, so it
 * doesn't hold a place under the cap.
 */
export async function countDashboards(scope: DashboardScope) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(cloudDashboards)
    .where(
      and(
        inScope(scope),
        or(isNotNull(cloudDashboards.createdByUserId), isNotNull(cloudDashboards.sharedAt)),
      ),
    );
  return Number(row?.count ?? 0);
}

/**
 * The viewer's own dashboards and the project's shared ones, most recently
 * edited first, with each tile's chart type for the landing card's preview
 * but without their queries.
 */
export async function listDashboards(viewer: DashboardViewer) {
  const rows = await db
    .select({
      id: cloudDashboards.id,
      title: cloudDashboards.title,
      revision: cloudDashboards.revision,
      sharedAt: cloudDashboards.sharedAt,
      tags: tagsOf,
      tileTypes: sql<string[]>`coalesce((
        SELECT jsonb_agg(tile -> 'chart' ->> 'type')
        FROM jsonb_array_elements(${cloudDashboards.document} -> 'tiles') AS tile
      ), '[]'::jsonb)`,
      createdById: creator.id,
      createdByName: creator.name,
      updatedById: editor.id,
      updatedByName: editor.name,
      createdAt: cloudDashboards.createdAt,
      updatedAt: cloudDashboards.updatedAt,
    })
    .from(cloudDashboards)
    .leftJoin(creator, eq(creator.id, cloudDashboards.createdByUserId))
    .leftJoin(editor, eq(editor.id, cloudDashboards.updatedByUserId))
    .where(visibleTo(viewer))
    .orderBy(desc(cloudDashboards.updatedAt))
    .limit(MAX_DASHBOARDS_PER_PROJECT);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    revision: Number(row.revision),
    tileTypes: row.tileTypes,
    tags: row.tags,
    ...access(viewer, row),
    createdBy: person({ id: row.createdById, name: row.createdByName }),
    updatedBy: person({ id: row.updatedById, name: row.updatedByName }),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  }));
}

export type DashboardSummary = Awaited<ReturnType<typeof listDashboards>>[number];

/** A dashboard the viewer may open: their own, or one shared with the project. */
export async function readDashboard(viewer: DashboardViewer, dashboardId: string) {
  const [row] = await db
    .select({
      id: cloudDashboards.id,
      title: cloudDashboards.title,
      document: cloudDashboards.document,
      revision: cloudDashboards.revision,
      sharedAt: cloudDashboards.sharedAt,
      tags: tagsOf,
      homeThreadId: cloudDashboards.homeThreadId,
      createdById: creator.id,
      createdByName: creator.name,
      updatedById: editor.id,
      updatedByName: editor.name,
      createdAt: cloudDashboards.createdAt,
      updatedAt: cloudDashboards.updatedAt,
    })
    .from(cloudDashboards)
    .leftJoin(creator, eq(creator.id, cloudDashboards.createdByUserId))
    .leftJoin(editor, eq(editor.id, cloudDashboards.updatedByUserId))
    .where(and(eq(cloudDashboards.id, dashboardId), visibleTo(viewer)))
    .limit(1);
  if (!row) return null;
  const permissions = access(viewer, row);
  return {
    id: row.id,
    title: row.title,
    // Saved before tiles compared themselves: its default comparison moves onto them.
    document: withTileCompares(row.document),
    revision: Number(row.revision),
    ...permissions,
    tags: row.tags,
    /** The owner's chat for it; never shown to anyone else, whose chats these aren't. */
    homeThreadId: permissions.mine ? (row.homeThreadId ?? null) : null,
    createdBy: person({ id: row.createdById, name: row.createdByName }),
    updatedBy: person({ id: row.updatedById, name: row.updatedByName }),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

export type StoredDashboard = NonNullable<Awaited<ReturnType<typeof readDashboard>>>;

/**
 * Creates a private dashboard owned by the viewer, and its first version, in
 * one statement: the HTTP driver has no transactions, and a dashboard
 * without its history must never exist. A copy takes the original's tags in the
 * same statement, so it is never without a restriction the original has.
 */
export async function createDashboard(
  viewer: DashboardViewer,
  document: AnalysisDocument,
  author: DashboardAuthor,
  copiedFrom?: string,
) {
  const { userId } = viewer;
  const json = JSON.stringify(document);
  const result = await db.execute<{ id: string }>(sql`
    WITH created AS (
      INSERT INTO cloud_dashboard (id, project_id, created_by_user_id,
        updated_by_user_id, title, document_json)
      VALUES (${crypto.randomUUID()}, ${viewer.projectId}, ${userId},
        ${userId}, ${document.title}, ${json}::jsonb)
      RETURNING id, revision
    ), versioned AS (
      INSERT INTO cloud_dashboard_version (dashboard_id, revision, document_json, author, user_id)
      SELECT id, revision, ${json}::jsonb, ${author}, ${userId} FROM created
    ), tagged AS (
      INSERT INTO cloud_dashboard_tag (dashboard_id, tag_id)
      SELECT created.id, original.tag_id
      FROM created JOIN cloud_dashboard_tag original
        ON original.dashboard_id = ${copiedFrom ?? null}::text
    )
    SELECT id FROM created
  `);
  return (await readDashboard(viewer, result.rows[0]!.id))!;
}

/**
 * Makes one of the viewer's own Production chats the home of one of their
 * own dashboards: the chat that just created or changed it. Both
 * must be the viewer's, in this project; otherwise nothing changes.
 */
export async function setDashboardHomeThread(
  viewer: DashboardViewer,
  dashboardId: string,
  threadId: string,
) {
  const thread = db
    .select({ id: assistantThreads.id })
    .from(assistantThreads)
    .where(
      and(
        eq(assistantThreads.id, threadId),
        eq(assistantThreads.projectId, viewer.projectId),
        eq(assistantThreads.userId, viewer.userId),
        eq(assistantThreads.kind, "published"),
      ),
    );
  const updated = await db
    .update(cloudDashboards)
    .set({ homeThreadId: threadId })
    .where(
      and(
        eq(cloudDashboards.id, dashboardId),
        inScope(viewer),
        ownedBy(viewer),
        sql`EXISTS (${thread})`,
      ),
    )
    .returning({ id: cloudDashboards.id });
  return updated.length > 0;
}

/** A duplicate's title, within the document's 120-character limit. */
export const duplicateTitle = copySuffixTitle;

/**
 * A private copy, owned by the viewer, of a dashboard they may open (their
 * own or a shared one), with its own history from revision 1 and the same tags:
 * sharing a copy can't get round a restriction. Null when the viewer can't see
 * the original.
 */
export async function duplicateDashboard(
  viewer: DashboardViewer,
  dashboardId: string,
  /** What of the original the copy holds. */
  documentOf: (original: StoredDashboard) => AnalysisDocument = (original) => original.document,
) {
  const original = await readDashboard(viewer, dashboardId);
  if (!original) return null;
  const title = duplicateTitle(original.title);
  return createDashboard(viewer, { ...documentOf(original), title }, "user", original.id);
}

/**
 * Saves a new revision of the viewer's own dashboard if it is still at
 * `expectedRevision`, and records it in the history, in one statement.
 * Returns `"stale"` when another tab or the assistant saved first, and null
 * when the viewer owns no such dashboard.
 */
export async function saveDashboard(
  viewer: DashboardViewer,
  dashboardId: string,
  document: AnalysisDocument,
  expectedRevision: number,
  author: DashboardAuthor,
): Promise<StoredDashboard | "stale" | null> {
  const { userId } = viewer;
  const json = JSON.stringify(document);
  const result = await db.execute<{ id: string; revision: number }>(sql`
    WITH updated AS (
      UPDATE cloud_dashboard
      SET document_json = ${json}::jsonb, title = ${document.title},
        revision = revision + 1, updated_at = now(), updated_by_user_id = ${userId}
      WHERE id = ${dashboardId} AND project_id = ${viewer.projectId}
        AND created_by_user_id = ${userId} AND revision = ${expectedRevision}
      RETURNING id, revision
    ), versioned AS (
      INSERT INTO cloud_dashboard_version (dashboard_id, revision, document_json, author, user_id)
      SELECT id, revision, ${json}::jsonb, ${author}, ${userId} FROM updated
    ), pruned AS (
      DELETE FROM cloud_dashboard_version
      WHERE dashboard_id IN (SELECT id FROM updated)
        AND revision <= (SELECT revision FROM updated) - ${MAX_VERSIONS_PER_DASHBOARD}
    )
    SELECT id, revision FROM updated
  `);
  const saved = await readDashboard(viewer, dashboardId);
  const written = result.rows[0];
  if (!written) return saved?.mine ? "stale" : null;
  // Another tab or the assistant may have saved since: answer with what this save wrote.
  const revision = Number(written.revision);
  return saved && saved.revision !== revision
    ? { ...saved, title: document.title, document, revision }
    : saved;
}

/**
 * Shares the viewer's own dashboard with the project, read-only, or stops
 * sharing it. Sharing again keeps the first `shared_at`. Null when the
 * viewer owns no such dashboard.
 */
export async function setDashboardShared(
  viewer: DashboardViewer,
  dashboardId: string,
  shared: boolean,
) {
  const [row] = await db
    .update(cloudDashboards)
    .set({ sharedAt: shared ? sql`coalesce(${cloudDashboards.sharedAt}, now())` : null })
    .where(and(eq(cloudDashboards.id, dashboardId), inScope(viewer), ownedBy(viewer)))
    .returning({ id: cloudDashboards.id });
  return row ? readDashboard(viewer, dashboardId) : null;
}

/**
 * Deletes the viewer's own dashboard. With `moderate` (an Admin), also a
 * shared dashboard someone else owns; another member's private dashboard
 * stays out of reach either way.
 */
export async function deleteDashboard(
  viewer: DashboardViewer,
  dashboardId: string,
  options: { readonly moderate?: boolean } = {},
) {
  const deleted = await db
    .delete(cloudDashboards)
    .where(
      and(
        eq(cloudDashboards.id, dashboardId),
        options.moderate ? visibleTo(viewer) : and(inScope(viewer), ownedBy(viewer)),
      ),
    )
    .returning({ id: cloudDashboards.id });
  return deleted.length > 0;
}

/** The history of the viewer's own dashboard, newest first, with who made each change. */
export async function listDashboardVersions(viewer: DashboardViewer, dashboardId: string) {
  const rows = await db
    .select({
      revision: cloudDashboardVersions.revision,
      author: cloudDashboardVersions.author,
      userId: user.id,
      userName: user.name,
      createdAt: cloudDashboardVersions.createdAt,
    })
    .from(cloudDashboardVersions)
    .innerJoin(cloudDashboards, eq(cloudDashboards.id, cloudDashboardVersions.dashboardId))
    .leftJoin(user, eq(user.id, cloudDashboardVersions.userId))
    .where(
      and(eq(cloudDashboardVersions.dashboardId, dashboardId), inScope(viewer), ownedBy(viewer)),
    )
    .orderBy(desc(cloudDashboardVersions.revision))
    .limit(MAX_VERSIONS_PER_DASHBOARD);
  return rows.map((row) => ({
    revision: Number(row.revision),
    author: row.author,
    user: person({ id: row.userId, name: row.userName }),
    createdAt: new Date(row.createdAt),
  }));
}

/** One revision of the viewer's own dashboard. */
export async function readDashboardVersion(
  viewer: DashboardViewer,
  dashboardId: string,
  revision: number,
) {
  const [row] = await db
    .select({
      revision: cloudDashboardVersions.revision,
      author: cloudDashboardVersions.author,
      document: cloudDashboardVersions.document,
      createdAt: cloudDashboardVersions.createdAt,
    })
    .from(cloudDashboardVersions)
    .innerJoin(cloudDashboards, eq(cloudDashboards.id, cloudDashboardVersions.dashboardId))
    .where(
      and(
        eq(cloudDashboardVersions.dashboardId, dashboardId),
        eq(cloudDashboardVersions.revision, revision),
        inScope(viewer),
        ownedBy(viewer),
      ),
    )
    .limit(1);
  return row ? { ...row, revision: Number(row.revision) } : null;
}

/**
 * Every dashboard in the project someone can still open, with its document,
 * for checking a draft against them before it is published. Ones the viewer
 * can't open are included: their owners lose tiles too. `visible` says which
 * they may be told about; the caller must only count the rest.
 */
export async function listDashboardDocuments(viewer: DashboardViewer) {
  const rows = await db
    .select({
      id: cloudDashboards.id,
      title: cloudDashboards.title,
      document: cloudDashboards.document,
      visible: sql<boolean>`${visibleTo(viewer)}`,
      createdById: cloudDashboards.createdByUserId,
    })
    .from(cloudDashboards)
    .where(
      and(
        inScope(viewer),
        or(isNotNull(cloudDashboards.createdByUserId), isNotNull(cloudDashboards.sharedAt)),
      ),
    )
    .limit(MAX_DASHBOARDS_PER_PROJECT);
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    document: row.document,
    // Null only for a shared dashboard with no owner, compared with the viewer.
    visible: row.visible === true,
    createdById: row.createdById,
  }));
}
