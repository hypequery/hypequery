import { and, eq, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { cloudDashboards } from "@/db/schema";
import { rolesWith } from "@/lib/organizations/capabilities";

/**
 * Who may open a dashboard, in one place and in SQL: every read and write in
 * `store.ts` and `tag-store.ts` goes through `visibleTo`, so a path can't
 * forget it. It reads the member's role and groups as they are now, never the
 * plan: a restriction holds with no licence and after one ends.
 *
 * This decides which team members see a dashboard. It is not data-level
 * security: a member who may ask about a dataset still can.
 */

/** The project the dashboards belong to. */
export type DashboardScope = {
  readonly projectId: string;
};

/**
 * The member asking (decision 0022 §5): a dashboard belongs to the member who
 * created it and is private until they share it. They see their own and the
 * project's shared ones, and change only their own.
 */
export type DashboardViewer = DashboardScope & {
  readonly userId: string;
};

/** The roles that manage tags and groups, and see every shared dashboard. */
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

/** The user is in one of the groups a tag (an SQL expression for its id) is granted to. */
export const grantedTag = (userId: string, tagId: SQL) => sql`EXISTS (
  SELECT 1 FROM dashboard_tag_grant tag_grant
  JOIN member_group_member in_group ON in_group.group_id = tag_grant.group_id
  JOIN member grantee ON grantee.id = in_group.member_id
  WHERE tag_grant.tag_id = ${tagId} AND grantee.user_id = ${userId}
)`;

export const inScope = (scope: DashboardScope) => eq(cloudDashboards.projectId, scope.projectId);
export const ownedBy = (viewer: DashboardViewer) =>
  eq(cloudDashboards.createdByUserId, viewer.userId);

/** The viewer is an Owner or Admin of the dashboard's organisation. */
export const managedBy = (viewer: DashboardViewer) =>
  managesOrganization(
    viewer.userId,
    sql`(SELECT home.organization_id FROM project home WHERE home.id = ${cloudDashboards.projectId})`,
  );

/**
 * The dashboard has no restricted tag the viewer lacks. Every restricted tag
 * must be granted to them, not any one: adding a tag can then only narrow who
 * sees a dashboard, never widen it.
 */
const openByTags = (viewer: DashboardViewer) => sql`NOT EXISTS (
  SELECT 1 FROM cloud_dashboard_tag tagged
  JOIN dashboard_tag restricted ON restricted.id = tagged.tag_id
  WHERE tagged.dashboard_id = ${cloudDashboards.id} AND restricted.restricted_at IS NOT NULL
    AND NOT ${grantedTag(viewer.userId, sql`restricted.id`)}
)`;

/** The viewer's own dashboards, and the project's shared ones its tags let them see. */
export const visibleTo = (viewer: DashboardViewer) =>
  and(
    inScope(viewer),
    or(
      ownedBy(viewer),
      and(isNotNull(cloudDashboards.sharedAt), or(openByTags(viewer), managedBy(viewer))),
    ),
  );
