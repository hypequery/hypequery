import { sql } from "drizzle-orm";
import { db } from "@/db";

export type CodeDraftBaseRefresh = {
  organizationId: string;
  projectId: string;
  draftId: string;
  expectedBaseRevision: string | null;
  expectedPublishedRevision: string | null;
  expectedReleaseIdentity: string;
};

/** Lock project → draft, as upload/promotion do. This never activates a release. */
export async function refreshCodeDraftBase(input: CodeDraftBaseRefresh): Promise<boolean> {
  const result = await db.execute(sql`
    WITH locked_project AS MATERIALIZED (
      SELECT p.id, p.current_revision FROM project p
      WHERE p.id = ${input.projectId}
        AND p.organization_id = ${input.organizationId} AND p.managed_by = 'code'
      FOR UPDATE OF p
    ), named AS MATERIALIZED (
      SELECT d.id, d.base_revision, d.latest_release_identity, d.source, d.archived_at
      FROM deployment_draft d JOIN locked_project e ON d.project_id = e.id
      WHERE d.id = ${input.draftId} FOR UPDATE OF d
    )
    UPDATE deployment_draft d SET base_revision = ${input.expectedPublishedRevision}::text,
      updated_at = now()
    FROM locked_project e, named n
    WHERE d.id = n.id AND n.source = 'code' AND n.archived_at IS NULL
      AND n.base_revision IS NOT DISTINCT FROM ${input.expectedBaseRevision}::text
      AND n.latest_release_identity = ${input.expectedReleaseIdentity}
      AND e.current_revision IS NOT DISTINCT FROM ${input.expectedPublishedRevision}::text
      AND EXISTS (SELECT 1 FROM deployment_release r
        WHERE r.identity = n.latest_release_identity AND r.project_id = e.id)
    RETURNING d.id
  `);
  return result.rows.length === 1;
}
