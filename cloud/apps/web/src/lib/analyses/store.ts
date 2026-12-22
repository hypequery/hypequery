import { and, asc, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedAnalyses, embedAnalysisVersions } from "@/db/schema";
import { withTileCompares } from "@hypequery/embed/internal/dashboard-lib/tile-query";
import type { AnalysisDocument } from "./document";
import { brokenTiles } from "./drift";

/** Who an analysis belongs to: one end user of one tenant in one project. */
export type AnalysisOwner = {
  readonly projectId: string;
  readonly tenantKey: string;
  readonly subject: string;
};

export type AnalysisAuthor = "user" | "assistant";

/** Per end user: enough for a working library, not a store for everything. */
export const MAX_ANALYSES_PER_OWNER = 200;
/** Older revisions are pruned on save past this many. */
export const MAX_VERSIONS_PER_ANALYSIS = 100;

const ownedBy = (owner: AnalysisOwner) =>
  and(
    eq(embedAnalyses.projectId, owner.projectId),
    eq(embedAnalyses.tenantKey, owner.tenantKey),
    eq(embedAnalyses.ownerSubject, owner.subject),
  );

type AnalysisRow = {
  id: string;
  title: string;
  document: AnalysisDocument;
  revision: number;
  created_at: string | Date;
  updated_at: string | Date;
};

function analysis(row: AnalysisRow) {
  return {
    id: row.id,
    title: row.title,
    // Saved before tiles compared themselves: its default comparison moves onto them.
    document: withTileCompares(row.document),
    revision: Number(row.revision),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export type StoredAnalysis = ReturnType<typeof analysis>;

export async function countAnalyses(owner: AnalysisOwner) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(embedAnalyses)
    .where(ownedBy(owner));
  return Number(row?.count ?? 0);
}

/**
 * The owner's analyses, newest first, without their documents: each tile's
 * chart type, for the Library card's sketch, and whether it is shared.
 */
export async function listAnalyses(owner: AnalysisOwner) {
  const rows = await db
    .select({
      id: embedAnalyses.id,
      title: embedAnalyses.title,
      revision: embedAnalyses.revision,
      tileCount: sql<number>`jsonb_array_length(${embedAnalyses.document} -> 'tiles')`,
      tileTypes: sql<string[]>`coalesce((
        SELECT jsonb_agg(coalesce(tile -> 'chart' ->> 'type', 'bar'))
        FROM jsonb_array_elements(${embedAnalyses.document} -> 'tiles') AS tile
      ), '[]'::jsonb)`,
      sharedAt: embedAnalyses.sharedAt,
      updatedAt: embedAnalyses.updatedAt,
    })
    .from(embedAnalyses)
    .where(ownedBy(owner))
    .orderBy(desc(embedAnalyses.updatedAt))
    .limit(200);
  return rows.map(({ sharedAt, ...row }) => ({ ...row, shared: sharedAt !== null }));
}

export async function readAnalysis(owner: AnalysisOwner, analysisId: string) {
  const [row] = await db
    .select({
      id: embedAnalyses.id,
      title: embedAnalyses.title,
      document: embedAnalyses.document,
      revision: embedAnalyses.revision,
      createdAt: embedAnalyses.createdAt,
      updatedAt: embedAnalyses.updatedAt,
    })
    .from(embedAnalyses)
    .where(and(eq(embedAnalyses.id, analysisId), ownedBy(owner)))
    .limit(1);
  return row ?? null;
}

/**
 * Creates an analysis and its first version in one statement: the HTTP
 * driver has no transactions, and an analysis without its history must
 * never exist.
 */
export async function createAnalysis(
  owner: AnalysisOwner,
  document: AnalysisDocument,
  author: AnalysisAuthor,
): Promise<StoredAnalysis> {
  const json = JSON.stringify(document);
  const result = await db.execute<AnalysisRow>(sql`
    WITH created AS (
      INSERT INTO embed_analysis (id, project_id, tenant_key, owner_subject, title, document_json)
      VALUES (${crypto.randomUUID()}, ${owner.projectId}, ${owner.tenantKey}, ${owner.subject},
        ${document.title}, ${json}::jsonb)
      RETURNING id, title, document_json AS document, revision, created_at, updated_at
    ), versioned AS (
      INSERT INTO embed_analysis_version (analysis_id, revision, document_json, author)
      SELECT id, revision, ${json}::jsonb, ${author} FROM created
    )
    SELECT * FROM created
  `);
  return analysis(result.rows[0]!);
}

/**
 * Saves a new revision if the analysis is still at `expectedRevision`, and
 * records it in the history, in one statement. Returns `"stale"` when someone
 * (another tab, or the assistant) saved first, and null when the owner has no
 * such analysis.
 */
export async function saveAnalysis(
  owner: AnalysisOwner,
  analysisId: string,
  document: AnalysisDocument,
  expectedRevision: number,
  author: AnalysisAuthor,
): Promise<StoredAnalysis | "stale" | null> {
  const json = JSON.stringify(document);
  const result = await db.execute<AnalysisRow>(sql`
    WITH updated AS (
      UPDATE embed_analysis
      SET document_json = ${json}::jsonb, title = ${document.title},
        revision = revision + 1, updated_at = now()
      WHERE id = ${analysisId} AND project_id = ${owner.projectId}
        AND tenant_key = ${owner.tenantKey} AND owner_subject = ${owner.subject}
        AND revision = ${expectedRevision}
      RETURNING id, title, document_json AS document, revision, created_at, updated_at
    ), versioned AS (
      INSERT INTO embed_analysis_version (analysis_id, revision, document_json, author)
      SELECT id, revision, ${json}::jsonb, ${author} FROM updated
    ), pruned AS (
      DELETE FROM embed_analysis_version
      WHERE analysis_id IN (SELECT id FROM updated)
        AND revision <= (SELECT revision FROM updated) - ${MAX_VERSIONS_PER_ANALYSIS}
    )
    SELECT * FROM updated
  `);
  if (result.rows[0]) return analysis(result.rows[0]);
  return (await readAnalysis(owner, analysisId)) ? "stale" : null;
}

export async function deleteAnalysis(owner: AnalysisOwner, analysisId: string) {
  const deleted = await db
    .delete(embedAnalyses)
    .where(and(eq(embedAnalyses.id, analysisId), ownedBy(owner)))
    .returning({ id: embedAnalyses.id });
  return deleted.length > 0;
}

/** The analysis's history, newest first, if the owner has it. */
export async function listAnalysisVersions(owner: AnalysisOwner, analysisId: string) {
  return db
    .select({
      revision: embedAnalysisVersions.revision,
      author: embedAnalysisVersions.author,
      createdAt: embedAnalysisVersions.createdAt,
    })
    .from(embedAnalysisVersions)
    .innerJoin(embedAnalyses, eq(embedAnalyses.id, embedAnalysisVersions.analysisId))
    .where(and(eq(embedAnalysisVersions.analysisId, analysisId), ownedBy(owner)))
    .orderBy(desc(embedAnalysisVersions.revision))
    .limit(500);
}

export async function readAnalysisVersion(
  owner: AnalysisOwner,
  analysisId: string,
  revision: number,
) {
  const [row] = await db
    .select({
      revision: embedAnalysisVersions.revision,
      author: embedAnalysisVersions.author,
      document: embedAnalysisVersions.document,
      createdAt: embedAnalysisVersions.createdAt,
    })
    .from(embedAnalysisVersions)
    .innerJoin(embedAnalyses, eq(embedAnalyses.id, embedAnalysisVersions.analysisId))
    .where(
      and(
        eq(embedAnalysisVersions.analysisId, analysisId),
        eq(embedAnalysisVersions.revision, revision),
        ownedBy(owner),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * How many analyses in a project a contract would break, and how many
 * end users own them: what "who's affected" shows before a publish.
 * Pages through every analysis; one that can't be checked is counted as
 * affected rather than failing the whole count. Permission sets aren't
 * applied: a tile is broken if the contract itself can no longer run it.
 */
export async function countAnalysesBrokenBy(
  projectId: string,
  deployment: Parameters<typeof brokenTiles>[1],
) {
  const owners = new Set<string>();
  let analyses = 0;
  let after = "";
  for (;;) {
    const page = await db
      .select({
        id: embedAnalyses.id,
        document: embedAnalyses.document,
        tenantKey: embedAnalyses.tenantKey,
        ownerSubject: embedAnalyses.ownerSubject,
      })
      .from(embedAnalyses)
      .where(and(eq(embedAnalyses.projectId, projectId), gt(embedAnalyses.id, after)))
      .orderBy(asc(embedAnalyses.id))
      .limit(500);
    for (const row of page) {
      let broken: boolean;
      try {
        broken = brokenTiles(row.document, deployment).length > 0;
      } catch {
        broken = true;
      }
      if (broken) {
        analyses += 1;
        owners.add(`${row.tenantKey}\u0000${row.ownerSubject}`);
      }
    }
    if (page.length < 500) break;
    after = page.at(-1)!.id;
  }
  return { analyses, endUsers: owners.size };
}

/**
 * Shares the owner's analysis with everyone in their tenant, or stops sharing
 * it. Sharing again keeps the first `shared_at`, as dashboards do.
 */
export async function setAnalysisShared(owner: AnalysisOwner, analysisId: string, shared: boolean) {
  const [row] = await db
    .update(embedAnalyses)
    .set({ sharedAt: shared ? sql`coalesce(${embedAnalyses.sharedAt}, now())` : null })
    .where(and(eq(embedAnalyses.id, analysisId), ownedBy(owner)))
    .returning({ id: embedAnalyses.id, sharedAt: embedAnalyses.sharedAt });
  return row ?? null;
}

/**
 * Analyses shared in the viewer's tenant, newest first, with their documents
 * so the caller can drop what the viewer may not open. Owners are reported
 * only as "yours or not": their subjects are the customer's identifiers.
 */
export async function listSharedAnalyses(viewer: AnalysisOwner) {
  const rows = await db
    .select({
      id: embedAnalyses.id,
      title: embedAnalyses.title,
      ownerSubject: embedAnalyses.ownerSubject,
      document: embedAnalyses.document,
      updatedAt: embedAnalyses.updatedAt,
    })
    .from(embedAnalyses)
    .where(
      and(
        eq(embedAnalyses.projectId, viewer.projectId),
        eq(embedAnalyses.tenantKey, viewer.tenantKey),
        isNotNull(embedAnalyses.sharedAt),
      ),
    )
    .orderBy(desc(embedAnalyses.updatedAt))
    .limit(200);
  return rows.map(({ ownerSubject, ...row }) => ({
    ...row,
    mine: ownerSubject === viewer.subject,
  }));
}

/**
 * An analysis the viewer may open: their own, or one shared in their tenant.
 * Whether their permission set covers every tile is checked by the caller.
 */
export async function readVisibleAnalysis(viewer: AnalysisOwner, analysisId: string) {
  const [row] = await db
    .select({
      id: embedAnalyses.id,
      title: embedAnalyses.title,
      document: embedAnalyses.document,
      revision: embedAnalyses.revision,
      ownerSubject: embedAnalyses.ownerSubject,
      sharedAt: embedAnalyses.sharedAt,
      createdAt: embedAnalyses.createdAt,
      updatedAt: embedAnalyses.updatedAt,
    })
    .from(embedAnalyses)
    .where(
      and(
        eq(embedAnalyses.id, analysisId),
        eq(embedAnalyses.projectId, viewer.projectId),
        eq(embedAnalyses.tenantKey, viewer.tenantKey),
        sql`(${embedAnalyses.ownerSubject} = ${viewer.subject} OR ${embedAnalyses.sharedAt} IS NOT NULL)`,
      ),
    )
    .limit(1);
  if (!row) return null;
  const { ownerSubject, ...analysis } = row;
  return {
    ...analysis,
    access: ownerSubject === viewer.subject ? ("owner" as const) : ("viewer" as const),
  };
}
