import { sql } from "drizzle-orm";
import { db } from "@/db";
import { userActor, type AuditAction } from "@/lib/audit/events";
import { auditEventsFrom } from "@/lib/audit/store";
import type { OrganizationMember } from "@/lib/organizations/access-request";
import type { DatasetLimit } from "./rules";

/**
 * A project's dataset limits, as far as every instance needs them: reading
 * them, taking a group's access away, and ending one on purpose. Making a
 * limit and opening it to a group is in `ee/dataset-access`.
 */

/** An Owner or Admin, in the project they have open. */
export type ProjectManager = OrganizationMember & { readonly projectId: string };

export type ManagedLimit = DatasetLimit & {
  readonly groups: readonly { readonly id: string; readonly name: string }[];
};

/** Every limit in the project. For Owners and Admins: the caller checks. */
export async function readDatasetLimits(projectId: string): Promise<ManagedLimit[]> {
  const result = await db.execute<ManagedLimit>(sql`
    SELECT dataset_limit.id, dataset_limit.dataset_name AS name,
      dataset_limit.source_tables AS tables, dataset_limit.known_datasets AS known, coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', grp.id, 'name', grp.name) ORDER BY lower(grp.name))
        FROM dataset_limit_grant limit_grant JOIN member_group grp ON grp.id = limit_grant.group_id
        WHERE limit_grant.limit_id = dataset_limit.id
      ), '[]'::jsonb) AS groups
    FROM dataset_limit
    WHERE dataset_limit.project_id = ${projectId}
    ORDER BY lower(dataset_limit.dataset_name)
  `);
  return result.rows.map(({ id, name, tables, known, groups }) => ({
    id,
    name,
    tables,
    known,
    groups,
  }));
}

export const limitEvent = (actor: ProjectManager, action: AuditAction) => ({
  organizationId: actor.organizationId,
  projectId: actor.projectId,
  actor: userActor(actor.userId),
  action,
  targetType: "dataset",
});

/** Takes a limited dataset away from a group. With none left, only Owners and Admins have it. */
export async function revokeDatasetGrant(
  actor: ProjectManager,
  limitId: string,
  groupId: string,
): Promise<boolean> {
  const result = await db.execute<{ dataset: string }>(sql`
    WITH revoked AS (
      DELETE FROM dataset_limit_grant limit_grant
      USING dataset_limit, member_group grp
      WHERE limit_grant.limit_id = ${limitId} AND limit_grant.group_id = ${groupId}
        AND dataset_limit.id = limit_grant.limit_id AND grp.id = limit_grant.group_id
        AND dataset_limit.project_id = ${actor.projectId}
      RETURNING dataset_limit.dataset_name AS dataset, grp.name AS group_name
    ), audited AS (${auditEventsFrom(limitEvent(actor, "dataset.limit_grant_revoked"), {
      source: sql`revoked`,
      targetId: sql`revoked.dataset`,
      metadata: sql`jsonb_build_object('dataset', revoked.dataset, 'group', revoked.group_name)`,
    })})
    SELECT dataset FROM revoked
  `);
  return result.rows.length > 0;
}

/** Ends a limit on purpose: every member who can query the project may use the dataset again. */
export async function removeDatasetLimit(actor: ProjectManager, limitId: string): Promise<boolean> {
  const result = await db.execute<{ dataset: string }>(sql`
    WITH removed AS (
      DELETE FROM dataset_limit
      WHERE id = ${limitId} AND project_id = ${actor.projectId}
      RETURNING dataset_name AS dataset
    ), audited AS (${auditEventsFrom(limitEvent(actor, "dataset.limit_removed"), {
      source: sql`removed`,
      targetId: sql`removed.dataset`,
      metadata: sql`jsonb_build_object('dataset', removed.dataset)`,
    })})
    SELECT dataset FROM removed
  `);
  return result.rows.length > 0;
}
