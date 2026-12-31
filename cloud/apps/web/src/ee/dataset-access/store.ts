import { sql } from "drizzle-orm";
import { db } from "@/db";
import { auditEventsFrom } from "@/lib/audit/store";
import { limitEvent, type ProjectManager } from "@/lib/dataset-access/limit-store";
import type { DatasetIdentity } from "@/lib/dataset-access/rules";

/**
 * Limiting datasets to groups. The caller has checked the role and the
 * entitlement (`handler.ts`). What a limit does is enforced in
 * `lib/dataset-access`, which never asks about the licence.
 */

/**
 * Limits a dataset to a group: it closes to every other member in the same
 * statement. `known` is every dataset in the live version, so the limit can
 * tell a new dataset from one that was already there.
 */
export async function createDatasetLimit(
  actor: ProjectManager,
  dataset: DatasetIdentity,
  known: readonly DatasetIdentity[],
  groupId: string,
): Promise<"limited" | "exists" | "no-group"> {
  const result = await db.execute<{ found: boolean; created: boolean }>(sql`
    WITH grp AS (
      SELECT id, name FROM member_group
      WHERE id = ${groupId} AND organization_id = ${actor.organizationId}
    ), created AS (
      INSERT INTO dataset_limit
        (id, project_id, dataset_name, source_tables, known_datasets, created_by_user_id)
      SELECT ${crypto.randomUUID()}, project.id, ${dataset.name},
        ${JSON.stringify(dataset.tables)}::jsonb, ${JSON.stringify(known)}::jsonb, ${actor.userId}
      FROM project CROSS JOIN grp
      WHERE project.id = ${actor.projectId} AND project.organization_id = ${actor.organizationId}
      ON CONFLICT DO NOTHING
      RETURNING id, dataset_name
    ), granted AS (
      INSERT INTO dataset_limit_grant (limit_id, group_id)
      SELECT created.id, grp.id FROM created CROSS JOIN grp
      RETURNING limit_id
    ), audited AS (${auditEventsFrom(limitEvent(actor, "dataset.limit_granted"), {
      source: sql`created CROSS JOIN grp`,
      targetId: sql`created.dataset_name`,
      metadata: sql`jsonb_build_object('dataset', created.dataset_name, 'group', grp.name)`,
    })})
    SELECT EXISTS (SELECT 1 FROM grp) AS found, EXISTS (SELECT 1 FROM granted) AS created
  `);
  const row = result.rows[0]!;
  if (!row.found) return "no-group";
  return row.created ? "limited" : "exists";
}

/** Opens a limited dataset to one more group. False when the project has no such limit or group. */
export async function grantDataset(
  actor: ProjectManager,
  limitId: string,
  groupId: string,
): Promise<boolean> {
  const result = await db.execute<{ found: boolean }>(sql`
    WITH target AS (
      SELECT dataset_limit.id AS limit_id, dataset_limit.dataset_name AS dataset,
        grp.id AS group_id, grp.name AS group_name
      FROM dataset_limit
      JOIN project ON project.id = dataset_limit.project_id
      JOIN member_group grp ON grp.organization_id = project.organization_id
      WHERE dataset_limit.id = ${limitId} AND dataset_limit.project_id = ${actor.projectId}
        AND project.organization_id = ${actor.organizationId} AND grp.id = ${groupId}
    ), granted AS (
      INSERT INTO dataset_limit_grant (limit_id, group_id)
      SELECT limit_id, group_id FROM target
      ON CONFLICT DO NOTHING
      RETURNING limit_id
    ), audited AS (${auditEventsFrom(limitEvent(actor, "dataset.limit_granted"), {
      source: sql`granted JOIN target ON target.limit_id = granted.limit_id`,
      targetId: sql`target.dataset`,
      metadata: sql`jsonb_build_object('dataset', target.dataset, 'group', target.group_name)`,
    })})
    SELECT EXISTS (SELECT 1 FROM target) AS found
  `);
  return result.rows[0]!.found;
}
