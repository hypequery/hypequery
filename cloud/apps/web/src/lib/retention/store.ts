import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { organizationRetention, projects } from "@/db/schema";
import { auditEventValues } from "@/lib/audit/store";
import type { AuditActor } from "@/lib/audit/events";
import {
  DEFAULT_RETENTION,
  isRetentionDays,
  retentionDays,
  RETENTION_KEYS,
  RETENTION_PERIODS,
  shortenedPeriods,
  type RetentionChanges,
  type RetentionKey,
  type RetentionSettings,
} from "./periods";

const columns = {
  requestLogs: organizationRetention.requestLogDays,
  chats: organizationRetention.chatDays,
  auditLog: organizationRetention.auditLogDays,
};

/** What an organisation has set; every period null when it has set nothing. */
export async function readRetention(organizationId: string): Promise<RetentionSettings> {
  const [row] = await db
    .select(columns)
    .from(organizationRetention)
    .where(eq(organizationRetention.organizationId, organizationId))
    .limit(1);
  return row ?? DEFAULT_RETENTION;
}

/** How many days a project's organisation keeps one kind of history. */
export async function readProjectRetentionDays(
  projectId: string,
  key: RetentionKey,
): Promise<number> {
  const [row] = await db
    .select(columns)
    .from(organizationRetention)
    .innerJoin(projects, eq(projects.organizationId, organizationRetention.organizationId))
    .where(eq(projects.id, projectId))
    .limit(1);
  return retentionDays(row ?? DEFAULT_RETENTION, key);
}

export type RetentionChangeInput = {
  readonly organizationId: string;
  readonly actor: AuditActor;
  /** Only the periods to change; null, or the default's own number, returns one to the default. */
  readonly changes: RetentionChanges;
  /** The person has been told that shortening a period deletes data, and agreed. */
  readonly confirmed: boolean;
};

export type RetentionChangeResult =
  | { readonly status: "saved"; readonly settings: RetentionSettings }
  /** Nothing was saved: these periods get shorter, and nobody has agreed to that. */
  | { readonly status: "unconfirmed"; readonly shortened: readonly RetentionKey[] };

/** Audit metadata's names for the periods. */
const AUDIT_NAMES = {
  requestLogs: ["requestLogDays", "previousRequestLogDays"],
  chats: ["chatDays", "previousChatDays"],
  auditLog: ["auditLogDays", "previousAuditLogDays"],
} as const satisfies Record<RetentionKey, readonly [string, string]>;

const ATTEMPTS = 3;

/**
 * Saves an organisation's periods and records the change in its audit log, in
 * one statement. It says who may do it nowhere: the caller has checked the
 * member's role, and custom periods go through `saveCustomRetention` (ee),
 * which checks the plan. Returning to a default needs no plan.
 */
export async function changeRetention({
  organizationId,
  actor,
  changes,
  confirmed,
}: RetentionChangeInput): Promise<RetentionChangeResult> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const saved = await readRetention(organizationId);
    const next = applyChanges(saved, changes);
    const changed = RETENTION_KEYS.filter((key) => next[key] !== saved[key]);
    if (changed.length === 0) return { status: "saved", settings: saved };
    const shortened = shortenedPeriods(saved, next);
    if (shortened.length > 0 && !confirmed) return { status: "unconfirmed", shortened };

    const event = auditEventValues({
      organizationId,
      actor,
      action: "organization.retention_changed",
      targetType: "organization",
      targetId: organizationId,
      metadata: Object.fromEntries(
        changed.flatMap((key) => [
          [AUDIT_NAMES[key][0], retentionDays(next, key)],
          [AUDIT_NAMES[key][1], retentionDays(saved, key)],
        ]),
      ),
    });
    // Written only over the periods just read, so two people saving at once can't
    // shorten one neither of them agreed to.
    const result = await db.execute<{ id: string }>(sql`
      WITH saved AS (
        INSERT INTO organization_retention AS existing
          (organization_id, request_log_days, chat_days, audit_log_days, updated_at)
        VALUES (${organizationId}, ${next.requestLogs}::int, ${next.chats}::int, ${next.auditLog}::int, now())
        ON CONFLICT (organization_id) DO UPDATE SET
          request_log_days = excluded.request_log_days,
          chat_days = excluded.chat_days,
          audit_log_days = excluded.audit_log_days,
          updated_at = excluded.updated_at
        WHERE existing.request_log_days IS NOT DISTINCT FROM ${saved.requestLogs}::int
          AND existing.chat_days IS NOT DISTINCT FROM ${saved.chats}::int
          AND existing.audit_log_days IS NOT DISTINCT FROM ${saved.auditLog}::int
        RETURNING organization_id
      )
      INSERT INTO audit_event (
        id, organization_id, actor_type, actor_user_id, actor_credential_id,
        action, target_type, target_id, metadata_json
      )
      SELECT ${event.id}, saved.organization_id, ${event.actorType}, ${event.actorUserId}::text,
        ${event.actorCredentialId}::text, ${event.action}, ${event.targetType}, ${event.targetId}::text,
        ${JSON.stringify(event.metadata)}::jsonb
      FROM saved
      RETURNING id
    `);
    if (result.rows.length > 0) return { status: "saved", settings: next };
  }
  throw new Error("The retention periods kept changing while they were being saved.");
}

function applyChanges(saved: RetentionSettings, changes: RetentionChanges): RetentionSettings {
  const next = { ...saved };
  for (const key of RETENTION_KEYS) {
    const days = changes[key];
    if (days === undefined) continue;
    if (days !== null && !isRetentionDays(key, days))
      throw new RangeError(`${key} can't be kept for ${days} days.`);
    next[key] = days === RETENTION_PERIODS[key].defaultDays ? null : days;
  }
  return next;
}

/** Whether a change sets a period of the organisation's own, rather than returning to a default. */
export function setsCustomPeriod(changes: RetentionChanges): boolean {
  return RETENTION_KEYS.some((key) => {
    const days = changes[key];
    return days != null && days !== RETENTION_PERIODS[key].defaultDays;
  });
}
