import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { cloudDashboards } from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { atomically, auditEventsFrom } from "@/lib/audit/store";
import {
  grantedTag,
  managedBy,
  managesOrganization,
  ownedBy,
  visibleTo,
  type DashboardViewer,
} from "./access";
import { MAX_TAGS_PER_DASHBOARD, MAX_TAGS_PER_ORGANIZATION, type DashboardTag } from "./tags";

/**
 * Dashboard tags: free, for finding dashboards. Limiting a tag to groups is in
 * `ee/dashboard-access`; everything that keeps a limit in force, or takes one
 * away on purpose, is here, so it works with no licence.
 */

/** The member asking about the organisation's tags. */
export type OrganizationMember = {
  readonly organizationId: string;
  readonly userId: string;
};

/**
 * The tags a member may know about: open ones, limited ones their groups have,
 * and any on a dashboard of theirs. Owners and Admins see all. A limited tag's
 * name can say as much as a dashboard's title, so others don't see it.
 */
const knownTo = (member: OrganizationMember) => sql`(
  tag.restricted_at IS NULL
  OR ${grantedTag(member.userId, sql`tag.id`)}
  OR ${managesOrganization(member.userId, sql`tag.organization_id`)}
  OR EXISTS (
    SELECT 1 FROM cloud_dashboard_tag worn JOIN cloud_dashboard own ON own.id = worn.dashboard_id
    WHERE worn.tag_id = tag.id AND own.created_by_user_id = ${member.userId}
  )
)`;

const tagJson = sql`tag.id, tag.name, tag.restricted_at IS NOT NULL AS restricted`;

export async function listTags(member: OrganizationMember): Promise<DashboardTag[]> {
  const result = await db.execute<DashboardTag>(sql`
    SELECT ${tagJson} FROM dashboard_tag tag
    WHERE tag.organization_id = ${member.organizationId} AND ${knownTo(member)}
    ORDER BY lower(tag.name)
  `);
  return result.rows.map(({ id, name, restricted }) => ({ id, name, restricted }));
}

/** A new, open tag. `"taken"` for a name in use, whether or not the member may see that tag. */
export async function createTag(
  member: OrganizationMember,
  name: string,
): Promise<DashboardTag | "taken" | "full"> {
  const [{ count } = { count: 0 }] = (
    await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM dashboard_tag
      WHERE organization_id = ${member.organizationId}
    `)
  ).rows;
  if (Number(count) >= MAX_TAGS_PER_ORGANIZATION) return "full";
  const result = await db.execute<{ id: string }>(sql`
    INSERT INTO dashboard_tag (id, organization_id, name, created_by_user_id)
    VALUES (${crypto.randomUUID()}, ${member.organizationId}, ${name}, ${member.userId})
    ON CONFLICT DO NOTHING
    RETURNING id
  `);
  const id = result.rows[0]?.id;
  return id ? { id, name, restricted: false } : "taken";
}

/** Renames a tag; who sees what carries it doesn't change. Null when there is no such tag. */
export async function renameTag(
  member: OrganizationMember,
  tagId: string,
  name: string,
): Promise<"renamed" | "taken" | null> {
  const result = await db.execute<{ found: boolean; renamed: boolean }>(sql`
    WITH before AS (
      SELECT id, name FROM dashboard_tag
      WHERE id = ${tagId} AND organization_id = ${member.organizationId}
    ), renamed AS (
      UPDATE dashboard_tag tag SET name = ${name}, updated_at = now()
      FROM before WHERE tag.id = before.id AND NOT EXISTS (
        SELECT 1 FROM dashboard_tag other
        WHERE other.organization_id = tag.organization_id AND other.id <> tag.id
          AND lower(other.name) = lower(${name})
      )
      RETURNING tag.id, tag.name, before.name AS previous
    ), audited AS (${auditEventsFrom(
      { ...audit(member), action: "dashboard_tag.renamed", targetType: "dashboard_tag" },
      {
        source: sql`renamed WHERE renamed.name <> renamed.previous`,
        targetId: sql`renamed.id`,
        metadata: sql`jsonb_build_object('tag', renamed.name, 'previousTag', renamed.previous)`,
      },
    )})
    SELECT EXISTS (SELECT 1 FROM before) AS found, EXISTS (SELECT 1 FROM renamed) AS renamed
  `);
  const row = result.rows[0]!;
  if (!row.found) return null;
  return row.renamed ? "renamed" : "taken";
}

/**
 * Deletes an open tag and takes it off every dashboard. A limited one is
 * `"restricted"` and stays: deleting it would open its dashboards to everyone,
 * so an Owner or Admin removes the limit first, on purpose.
 */
export async function deleteTag(
  member: OrganizationMember,
  tagId: string,
): Promise<"deleted" | "restricted" | null> {
  const result = await db.execute<{ found: boolean; deleted: boolean }>(sql`
    WITH deleted AS (
      DELETE FROM dashboard_tag
      WHERE id = ${tagId} AND organization_id = ${member.organizationId} AND restricted_at IS NULL
      RETURNING id, name
    ), audited AS (${auditEventsFrom(
      { ...audit(member), action: "dashboard_tag.deleted", targetType: "dashboard_tag" },
      {
        source: sql`deleted`,
        targetId: sql`deleted.id`,
        metadata: sql`jsonb_build_object('tag', deleted.name)`,
      },
    )})
    SELECT EXISTS (SELECT 1 FROM deleted) AS deleted, EXISTS (
      SELECT 1 FROM dashboard_tag
      WHERE id = ${tagId} AND organization_id = ${member.organizationId}
    ) AS found
  `);
  const row = result.rows[0]!;
  if (row.deleted) return "deleted";
  return row.found ? "restricted" : null;
}

/**
 * Opens a limited tag to everyone again: the one way a limit ends. False when
 * the organisation has no such limited tag.
 */
export async function unrestrictTag(member: OrganizationMember, tagId: string): Promise<boolean> {
  const result = await atomically((executor) => [
    executor.execute<{ id: string }>(sql`
      WITH opened AS (
        UPDATE dashboard_tag SET restricted_at = NULL, updated_at = now()
        WHERE id = ${tagId} AND organization_id = ${member.organizationId}
          AND restricted_at IS NOT NULL
        RETURNING id, name
      ), audited AS (${auditEventsFrom(
        { ...audit(member), action: "dashboard_tag.unrestricted", targetType: "dashboard_tag" },
        {
          source: sql`opened`,
          targetId: sql`opened.id`,
          metadata: sql`jsonb_build_object('tag', opened.name)`,
        },
      )})
      SELECT id FROM opened
    `),
    // A second statement: the first holds the tag's row, so no grant is added in between
    // and left behind for the next time the tag is limited.
    executor.execute(sql`
      DELETE FROM dashboard_tag_grant WHERE tag_id IN (
        SELECT id FROM dashboard_tag
        WHERE id = ${tagId} AND organization_id = ${member.organizationId}
          AND restricted_at IS NULL
      )
    `),
  ]);
  return result.rows.length > 0;
}

/**
 * Takes a limited tag away from one group. The tag stays limited, even when no
 * group is left: then only Owners, Admins and each dashboard's owner see it.
 */
export async function revokeTagGrant(
  member: OrganizationMember,
  tagId: string,
  groupId: string,
): Promise<boolean> {
  const result = await db.execute<{ id: string }>(sql`
    WITH revoked AS (
      DELETE FROM dashboard_tag_grant tag_grant
      USING dashboard_tag tag, member_group grp
      WHERE tag_grant.tag_id = ${tagId} AND tag_grant.group_id = ${groupId}
        AND tag.id = tag_grant.tag_id AND grp.id = tag_grant.group_id
        AND tag.organization_id = ${member.organizationId}
      RETURNING tag.id, tag.name AS tag, grp.name AS group_name
    ), audited AS (${auditEventsFrom(
      { ...audit(member), action: "dashboard_tag.grant_revoked", targetType: "dashboard_tag" },
      {
        source: sql`revoked`,
        targetId: sql`revoked.id`,
        metadata: sql`jsonb_build_object('tag', revoked.tag, 'group', revoked.group_name)`,
      },
    )})
    SELECT id FROM revoked
  `);
  return result.rows.length > 0;
}

/** Dashboards whose tags the viewer may change: their own, and for an Owner or Admin any shared one. */
const taggable = (viewer: DashboardViewer, dashboardId: string) => sql`
  SELECT ${cloudDashboards.id} AS id, ${cloudDashboards.projectId} AS project_id,
    (SELECT home.organization_id FROM project home WHERE home.id = ${cloudDashboards.projectId})
      AS organization_id,
    ${managedBy(viewer)} AS managed
  FROM ${cloudDashboards}
  WHERE ${and(eq(cloudDashboards.id, dashboardId), visibleTo(viewer))}
    AND (${ownedBy(viewer)} OR ${managedBy(viewer)})
`;

/** The organisation a dashboard's events belong to, read before the change records one. */
async function organizationOf(viewer: DashboardViewer): Promise<string | null> {
  const result = await db.execute<{ id: string }>(
    sql`SELECT organization_id AS id FROM project WHERE id = ${viewer.projectId}`,
  );
  return result.rows[0]?.id ?? null;
}

/**
 * Puts a tag the viewer knows about on a dashboard. That never widens who sees
 * it, so a limited tag may be added by the dashboard's owner even if they
 * aren't in its groups: they keep seeing their own dashboard.
 */
export async function addDashboardTag(viewer: DashboardViewer, dashboardId: string, tagId: string) {
  const organizationId = await organizationOf(viewer);
  if (!organizationId) return;
  await db.execute(sql`
    WITH target AS (${taggable(viewer, dashboardId)}), added AS (
      INSERT INTO cloud_dashboard_tag (dashboard_id, tag_id)
      SELECT target.id, tag.id
      FROM target JOIN dashboard_tag tag ON tag.organization_id = target.organization_id
      WHERE tag.id = ${tagId} AND ${knownTo({ organizationId, userId: viewer.userId })}
        AND (SELECT count(*) FROM cloud_dashboard_tag WHERE dashboard_id = target.id)
          < ${MAX_TAGS_PER_DASHBOARD}
      ON CONFLICT DO NOTHING
      RETURNING dashboard_id, tag_id
    )
    ${restrictedTagEvent(viewer, organizationId, "dashboard.restricted_tag_added", "added")}
  `);
}

/**
 * Takes a tag off a dashboard. A limited one only for an Owner or Admin: it may
 * let more people see the dashboard, so its owner can't do it alone.
 */
export async function removeDashboardTag(
  viewer: DashboardViewer,
  dashboardId: string,
  tagId: string,
) {
  const organizationId = await organizationOf(viewer);
  if (!organizationId) return;
  await db.execute(sql`
    WITH target AS (${taggable(viewer, dashboardId)}), removed AS (
      DELETE FROM cloud_dashboard_tag tagged USING target, dashboard_tag tag
      WHERE tagged.dashboard_id = target.id AND tagged.tag_id = ${tagId} AND tag.id = tagged.tag_id
        AND (tag.restricted_at IS NULL OR target.managed)
      RETURNING tagged.dashboard_id, tagged.tag_id
    )
    ${restrictedTagEvent(viewer, organizationId, "dashboard.restricted_tag_removed", "removed")}
  `);
}

function restrictedTagEvent(
  viewer: DashboardViewer,
  organizationId: string,
  action: "dashboard.restricted_tag_added" | "dashboard.restricted_tag_removed",
  changed: "added" | "removed",
) {
  return auditEventsFrom(
    {
      ...audit({ organizationId, userId: viewer.userId }),
      projectId: viewer.projectId,
      action,
      targetType: "dashboard",
    },
    {
      source: sql`${sql.raw(changed)} changed JOIN dashboard_tag tag
        ON tag.id = changed.tag_id AND tag.restricted_at IS NOT NULL`,
      targetId: sql`changed.dashboard_id`,
      // The tag only: a private dashboard's title isn't an Admin's to read.
      metadata: sql`jsonb_build_object('tag', tag.name)`,
    },
  );
}

const audit = (member: OrganizationMember) => ({
  organizationId: member.organizationId,
  actor: userActor(member.userId),
});
