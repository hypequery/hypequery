import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Resets the data model to a blank canvas: the draft and every release chat or
 * code published to the project (activations, releases, operations,
 * unshared bundles) go, and Inbox feedback waiting in a draft is open again.
 * The project retains its authoring mode.
 * One statement, so it is atomic on both
 * drivers. Credentials and the ClickHouse connection stay.
 */
export async function resetDataModel(projectId: string): Promise<void> {
  const result = await db.execute(sql`
    WITH reset_project AS (
      UPDATE project
      SET current_revision = NULL, published_version_counter = 0
      WHERE id = ${projectId}
      RETURNING id
    ), onboarding_entries AS (
      DELETE FROM onboarding_entry WHERE project_id IN (SELECT id FROM reset_project)
    ), drafts AS (
      DELETE FROM semantic_draft WHERE project_id IN (SELECT id FROM reset_project)
    ), deployment_drafts AS (
      DELETE FROM deployment_draft WHERE project_id IN (SELECT id FROM reset_project)
    ), waiting_feedback AS (
      -- Inbox feedback that waited in a draft is open again; its pending verified answers go.
      SELECT id, verified_answer_id FROM answer_feedback
      WHERE project_id IN (SELECT id FROM reset_project) AND status = 'inDraft'
    ), reopened_feedback AS (
      UPDATE answer_feedback f
      SET status = 'open', draft_id = NULL, draft_name = NULL, verified_answer_id = NULL,
        corrected_query = NULL, fix = NULL, updated_at = now()
      FROM waiting_feedback w WHERE f.id = w.id
    ), removed_verified AS (
      UPDATE verified_answer SET status = 'removed', removed_at = now()
      WHERE project_id IN (SELECT id FROM reset_project) AND status = 'pending-release'
        AND id IN (SELECT verified_answer_id FROM waiting_feedback WHERE verified_answer_id IS NOT NULL)
    ), versions AS (
      DELETE FROM deployment_version WHERE project_id IN (SELECT id FROM reset_project)
      RETURNING project_id
    ), activations AS (
      -- These references order deletion ahead of dependent releases.
      DELETE FROM deployment_activation WHERE project_id IN (SELECT id FROM reset_project)
        AND (SELECT count(*) FROM versions) >= 0
      RETURNING project_id
    ), operations AS (
      DELETE FROM deployment_operation WHERE project_id IN (SELECT id FROM reset_project)
    ), releases AS (
      DELETE FROM deployment_release WHERE project_id IN (SELECT id FROM reset_project)
        AND (SELECT count(*) FROM versions) >= 0 AND (SELECT count(*) FROM activations) >= 0
      RETURNING bundle_identity
    ), bundles AS (
      DELETE FROM deployment_bundle AS bundle
      WHERE bundle.identity IN (SELECT bundle_identity FROM releases)
        AND NOT EXISTS (
          SELECT 1 FROM deployment_release AS other
          WHERE other.bundle_identity = bundle.identity AND other.project_id <> ${projectId}
        )
    )
    SELECT id FROM reset_project
  `);
  if (result.rows.length === 0) throw new Error("The project was not found.");
}
