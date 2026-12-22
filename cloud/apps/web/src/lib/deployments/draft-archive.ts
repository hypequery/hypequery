import { sql } from "drizzle-orm";
import { db } from "@/db";
import { readVerifiedStoredDeploymentRelease } from "@/lib/control-plane/postgres";
import { SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import type { loadDraftResource } from "./draft-resource";
import { versionForActivation } from "./versions";

/** A draft resource and who acts on it: a dashboard session or a registry operation. */
type AuthorizedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftResource>>> & {
  readonly userId: string;
};

export async function readArchivedDraft(auth: AuthorizedDraft) {
  const named = auth.named;
  if (!named.archivedAt || !named.latestReleaseIdentity || !named.baseRevision)
    throw new SemanticDraftConflictError();
  const saved = await readVerifiedStoredDeploymentRelease(named.latestReleaseIdentity);
  if (!saved || saved.projectId !== auth.target.project.id) throw new SemanticDraftConflictError();
  return {
    id: named.id,
    name: named.name,
    source: named.source,
    archivedAt: named.archivedAt.toISOString(),
    baseRevision: named.baseRevision,
    releaseIdentity: named.latestReleaseIdentity,
    publishedVersion: (await versionForActivation(named.baseRevision))?.label ?? null,
    contract: saved.bundle.contract,
  };
}

/** Reopen the exact archived publication; no activation, release or base moves. */
export async function reopenArchivedDraft(
  auth: AuthorizedDraft,
  expected: { expectedBaseRevision: string; expectedReleaseIdentity: string },
) {
  const result = await db.execute(sql`
    WITH locked_project AS MATERIALIZED (
      SELECT id, managed_by FROM project
      WHERE id = ${auth.target.project.id} FOR UPDATE
    ), named AS MATERIALIZED (
      SELECT d.id, d.source FROM deployment_draft d JOIN locked_project p ON d.project_id = p.id
      WHERE d.id = ${auth.draftId} AND d.archived_at IS NOT NULL
        AND d.base_revision = ${expected.expectedBaseRevision}
        AND d.latest_release_identity = ${expected.expectedReleaseIdentity}
        AND p.managed_by = d.source
      FOR UPDATE OF d
    ), opened AS (
      UPDATE deployment_draft d SET archived_at = NULL, updated_at = now()
      FROM named n WHERE d.id = n.id RETURNING d.id, d.name, d.source
    ), working AS (
      UPDATE semantic_draft s SET archived_at = NULL, revision = s.revision + 1,
        updated_by_user_id = ${auth.userId}, updated_at = now()
      FROM opened d WHERE s.deployment_draft_id = d.id AND s.archived_at IS NOT NULL
      RETURNING s.deployment_draft_id
    ) SELECT * FROM opened
  `);
  if (result.rows.length !== 1) throw new SemanticDraftConflictError();
  return result.rows[0] as { id: string; name: string; source: "chat" | "code" };
}
