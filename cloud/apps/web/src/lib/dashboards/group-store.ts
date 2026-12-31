import { sql } from "drizzle-orm";
import { db } from "@/db";
import { userActor } from "@/lib/audit/events";
import { auditEventsFrom } from "@/lib/audit/store";
import type { OrganizationMember } from "@/lib/organizations/access-request";

/**
 * Groups of organisation members, as far as every instance needs them: reading
 * them, and taking access away. Making groups and adding to them, which can
 * give access, is in `ee/dashboard-access` and needs the entitlement.
 */

export type GroupMember = {
  /** The membership, not the user: it ends when they leave the organisation. */
  readonly memberId: string;
  readonly name: string;
  readonly email: string;
};

export type MemberGroup = {
  readonly id: string;
  readonly name: string;
  readonly members: readonly GroupMember[];
};

/** A tag with the groups it is limited to, for Owners and Admins. */
export type ManagedTag = {
  readonly id: string;
  readonly name: string;
  readonly restricted: boolean;
  readonly groups: readonly { readonly id: string; readonly name: string }[];
};

/** Every tag and group in the organisation. For Owners and Admins: the caller checks. */
export async function readDashboardAccess(
  organizationId: string,
): Promise<{ readonly tags: ManagedTag[]; readonly groups: MemberGroup[] }> {
  const [tags, groups] = await Promise.all([
    db.execute<ManagedTag>(sql`
      SELECT tag.id, tag.name, tag.restricted_at IS NOT NULL AS restricted, coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', grp.id, 'name', grp.name) ORDER BY lower(grp.name))
        FROM dashboard_tag_grant tag_grant JOIN member_group grp ON grp.id = tag_grant.group_id
        WHERE tag_grant.tag_id = tag.id
      ), '[]'::jsonb) AS groups
      FROM dashboard_tag tag
      WHERE tag.organization_id = ${organizationId}
      ORDER BY lower(tag.name)
    `),
    readMemberGroups(organizationId),
  ]);
  return {
    tags: tags.rows.map(({ id, name, restricted, groups }) => ({ id, name, restricted, groups })),
    groups,
  };
}

/** Every group in the organisation, with its members. For Owners and Admins: the caller checks. */
export async function readMemberGroups(organizationId: string): Promise<MemberGroup[]> {
  const groups = await db.execute<MemberGroup>(sql`
    SELECT grp.id, grp.name, coalesce((
      SELECT jsonb_agg(
        jsonb_build_object('memberId', member.id, 'name', person.name, 'email', person.email)
        ORDER BY lower(person.name), person.email
      )
      FROM member_group_member in_group
      JOIN member ON member.id = in_group.member_id
      JOIN "user" person ON person.id = member.user_id
      WHERE in_group.group_id = grp.id
    ), '[]'::jsonb) AS members
    FROM member_group grp
    WHERE grp.organization_id = ${organizationId}
    ORDER BY lower(grp.name)
  `);
  return groups.rows.map(({ id, name, members }) => ({ id, name, members }));
}

/**
 * Deletes a group. Tags limited to it stay limited (`dashboard_tag.restricted_at`),
 * and so do datasets (`dataset_limit`), so nothing opens to anyone new. False when there is no such group.
 */
export async function deleteGroup(actor: OrganizationMember, groupId: string): Promise<boolean> {
  const result = await db.execute<{ id: string }>(sql`
    WITH deleted AS (
      DELETE FROM member_group
      WHERE id = ${groupId} AND organization_id = ${actor.organizationId}
      RETURNING id, name
    ), audited AS (${auditEventsFrom(
      {
        organizationId: actor.organizationId,
        actor: userActor(actor.userId),
        action: "member_group.deleted",
        targetType: "member_group",
      },
      {
        source: sql`deleted`,
        targetId: sql`deleted.id`,
        metadata: sql`jsonb_build_object('group', deleted.name, 'tags', coalesce((
          SELECT jsonb_agg(tag.name) FROM (
            SELECT tag.name FROM dashboard_tag_grant tag_grant
            JOIN dashboard_tag tag ON tag.id = tag_grant.tag_id
            WHERE tag_grant.group_id = deleted.id ORDER BY lower(tag.name) LIMIT 32
          ) tag
        ), '[]'::jsonb), 'datasets', coalesce((
          SELECT jsonb_agg(limited.name) FROM (
            SELECT dataset_limit.dataset_name AS name FROM dataset_limit_grant limit_grant
            JOIN dataset_limit ON dataset_limit.id = limit_grant.limit_id
            WHERE limit_grant.group_id = deleted.id ORDER BY lower(dataset_limit.dataset_name) LIMIT 32
          ) limited
        ), '[]'::jsonb))`,
      },
    )})
    SELECT id FROM deleted
  `);
  return result.rows.length > 0;
}

/** Takes a member out of a group. False when they weren't in it. */
export async function removeGroupMember(
  actor: OrganizationMember,
  groupId: string,
  memberId: string,
): Promise<boolean> {
  const result = await db.execute<{ id: string }>(sql`
    WITH removed AS (
      DELETE FROM member_group_member in_group
      USING member_group grp, member, "user" person
      WHERE in_group.group_id = ${groupId} AND in_group.member_id = ${memberId}
        AND grp.id = in_group.group_id AND grp.organization_id = ${actor.organizationId}
        AND member.id = in_group.member_id AND person.id = member.user_id
      RETURNING grp.id, grp.name, person.id AS user_id, person.email
    ), audited AS (${auditEventsFrom(
      {
        organizationId: actor.organizationId,
        actor: userActor(actor.userId),
        action: "member_group.member_removed",
        targetType: "member_group",
      },
      {
        source: sql`removed`,
        targetId: sql`removed.id`,
        metadata: sql`jsonb_build_object(
          'group', removed.name, 'userId', removed.user_id, 'email', removed.email
        )`,
      },
    )})
    SELECT id FROM removed
  `);
  return result.rows.length > 0;
}
