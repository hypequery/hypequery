import { sql } from "drizzle-orm";
import { db } from "@/db";
import { managesOrganization } from "@/lib/organizations/managers";
import type { DatasetLimit } from "./rules";

/** The project's limits this member doesn't pass: they manage it, or are in one of its groups. */
export async function limitsAgainst(projectId: string, userId: string): Promise<DatasetLimit[]> {
  const result = await db.execute<DatasetLimit>(sql`
    SELECT dataset_limit.id, dataset_limit.dataset_name AS name,
      dataset_limit.source_tables AS tables, dataset_limit.known_datasets AS known
    FROM dataset_limit
    JOIN project ON project.id = dataset_limit.project_id
    WHERE dataset_limit.project_id = ${projectId}
      AND NOT ${managesOrganization(userId, sql`project.organization_id`)}
      AND NOT EXISTS (
        SELECT 1 FROM dataset_limit_grant limit_grant
        JOIN member_group_member in_group ON in_group.group_id = limit_grant.group_id
        JOIN member grantee ON grantee.id = in_group.member_id
        WHERE limit_grant.limit_id = dataset_limit.id AND grantee.user_id = ${userId}
          AND grantee.organization_id = project.organization_id
      )
  `);
  return result.rows;
}
