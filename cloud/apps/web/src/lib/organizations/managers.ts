import { sql, type SQL } from "drizzle-orm";
import { rolesWith } from "./capabilities";

/** The roles that manage tags, groups and dataset limits, and that no limit applies to. */
const MANAGER_ROLES = sql.join(
  rolesWith("organization:manage").map((role) => sql`${role}`),
  sql`, `,
);

/** The user is an Owner or Admin of the organisation (an SQL expression naming it) now. */
export const managesOrganization = (userId: string, organizationId: SQL) => sql`EXISTS (
  SELECT 1 FROM member manager
  WHERE manager.organization_id = ${organizationId} AND manager.user_id = ${userId}
    AND manager.role IN (${MANAGER_ROLES})
)`;
