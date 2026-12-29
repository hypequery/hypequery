import { sql } from "drizzle-orm";
import { db } from "@/db";
import { userActor, type AuditAction } from "@/lib/audit/events";
import { auditEventsFrom } from "@/lib/audit/store";
import type { OrganizationMember } from "@/lib/organizations/access-request";
import { MAX_GROUPS_PER_ORGANIZATION } from "@/lib/dashboards/tags";

/**
 * Making groups, filling them, and limiting dashboard tags to them. The caller
 * has checked the role and the entitlement (`handler.ts`). What a limit does is
 * enforced in `lib/dashboards/access.ts`, which never asks about the licence.
 */

const event = (
  actor: OrganizationMember,
  action: AuditAction,
  targetType: "member_group" | "dashboard_tag",
) => ({
  organizationId: actor.organizationId,
  actor: userActor(actor.userId),
  action,
  targetType,
});

export async function createGroup(
  actor: OrganizationMember,
  name: string,
): Promise<{ readonly id: string; readonly name: string } | "taken" | "full"> {
  const [{ count } = { count: 0 }] = (
    await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM member_group
      WHERE organization_id = ${actor.organizationId}
    `)
  ).rows;
  if (Number(count) >= MAX_GROUPS_PER_ORGANIZATION) return "full";
  const result = await db.execute<{ id: string }>(sql`
    WITH created AS (
      INSERT INTO member_group (id, organization_id, name)
      VALUES (${crypto.randomUUID()}, ${actor.organizationId}, ${name})
      ON CONFLICT DO NOTHING
      RETURNING id, name
    ), audited AS (${auditEventsFrom(event(actor, "member_group.created", "member_group"), {
      source: sql`created`,
      targetId: sql`created.id`,
      metadata: sql`jsonb_build_object('group', created.name)`,
    })})
    SELECT id FROM created
  `);
  const id = result.rows[0]?.id;
  return id ? { id, name } : "taken";
}

export async function renameGroup(
  actor: OrganizationMember,
  groupId: string,
  name: string,
): Promise<"renamed" | "taken" | null> {
  const result = await db.execute<{ found: boolean; renamed: boolean }>(sql`
    WITH before AS (
      SELECT id, name FROM member_group
      WHERE id = ${groupId} AND organization_id = ${actor.organizationId}
    ), renamed AS (
      UPDATE member_group grp SET name = ${name}, updated_at = now()
      FROM before WHERE grp.id = before.id AND NOT EXISTS (
        SELECT 1 FROM member_group other
        WHERE other.organization_id = grp.organization_id AND other.id <> grp.id
          AND lower(other.name) = lower(${name})
      )
      RETURNING grp.id, grp.name, before.name AS previous
    ), audited AS (${auditEventsFrom(event(actor, "member_group.renamed", "member_group"), {
      source: sql`renamed WHERE renamed.name <> renamed.previous`,
      targetId: sql`renamed.id`,
      metadata: sql`jsonb_build_object('group', renamed.name, 'previousGroup', renamed.previous)`,
    })})
    SELECT EXISTS (SELECT 1 FROM before) AS found, EXISTS (SELECT 1 FROM renamed) AS renamed
  `);
  const row = result.rows[0]!;
  if (!row.found) return null;
  return row.renamed ? "renamed" : "taken";
}

/** Puts a member of the same organisation in a group. False when either isn't in it. */
export async function addGroupMember(
  actor: OrganizationMember,
  groupId: string,
  memberId: string,
): Promise<boolean> {
  const result = await db.execute<{ found: boolean }>(sql`
    WITH target AS (
      SELECT grp.id AS group_id, grp.name, member.id AS member_id, person.id AS user_id, person.email
      FROM member_group grp
      JOIN member ON member.organization_id = grp.organization_id
      JOIN "user" person ON person.id = member.user_id
      WHERE grp.id = ${groupId} AND grp.organization_id = ${actor.organizationId}
        AND member.id = ${memberId}
    ), added AS (
      INSERT INTO member_group_member (group_id, member_id)
      SELECT group_id, member_id FROM target
      ON CONFLICT DO NOTHING
      RETURNING member_id
    ), audited AS (${auditEventsFrom(event(actor, "member_group.member_added", "member_group"), {
      source: sql`added JOIN target ON target.member_id = added.member_id`,
      targetId: sql`target.group_id`,
      metadata: sql`jsonb_build_object(
        'group', target.name, 'userId', target.user_id, 'email', target.email
      )`,
    })})
    SELECT EXISTS (SELECT 1 FROM target) AS found
  `);
  return result.rows[0]!.found;
}

/**
 * Limits a tag to a group, or to one more. The first grant restricts the tag:
 * dashboards that carry it close to everyone else in the same statement. False
 * when the organisation has no such tag or group.
 */
export async function grantTag(
  actor: OrganizationMember,
  tagId: string,
  groupId: string,
): Promise<boolean> {
  const result = await db.execute<{ id: string }>(sql`
    WITH restricted AS (
      UPDATE dashboard_tag tag
      SET restricted_at = coalesce(tag.restricted_at, now()), updated_at = now()
      FROM member_group grp
      WHERE tag.id = ${tagId} AND tag.organization_id = ${actor.organizationId}
        AND grp.id = ${groupId} AND grp.organization_id = tag.organization_id
      RETURNING tag.id, tag.name AS tag, grp.id AS group_id, grp.name AS group_name
    ), granted AS (
      INSERT INTO dashboard_tag_grant (tag_id, group_id)
      SELECT id, group_id FROM restricted
      ON CONFLICT DO NOTHING
      RETURNING tag_id
    ), audited AS (${auditEventsFrom(event(actor, "dashboard_tag.granted", "dashboard_tag"), {
      source: sql`granted JOIN restricted ON restricted.id = granted.tag_id`,
      targetId: sql`restricted.id`,
      metadata: sql`jsonb_build_object('tag', restricted.tag, 'group', restricted.group_name)`,
    })})
    SELECT id FROM restricted
  `);
  return result.rows.length > 0;
}
