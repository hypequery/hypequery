import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { auditEvents, user } from "@/db/schema";
import {
  sanitizeAuditMetadata,
  type AuditAction,
  type AuditActor,
  type AuditMetadata,
} from "./events";

export { atomically } from "@/lib/db/atomically";

type Database = typeof db;

export type AuditEventInput = {
  readonly organizationId: string;
  readonly projectId?: string | null;
  readonly actor: AuditActor;
  readonly action: AuditAction;
  readonly targetType: string;
  readonly targetId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly createdAt?: Date;
};

/** The row to insert: sanitized metadata, and an actor that matches its type. */
export function auditEventValues(input: AuditEventInput): typeof auditEvents.$inferInsert {
  return {
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    projectId: input.projectId ?? null,
    actorType: input.actor.type,
    actorUserId: input.actor.type === "system" ? null : (input.actor.userId ?? null),
    actorCredentialId: input.actor.credentialId ?? null,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ?? null,
    metadata: sanitizeAuditMetadata(input.metadata),
    createdAt: input.createdAt ?? new Date(),
  };
}

/**
 * Records one event. Pass the transaction as `executor` when the change it
 * describes is written in one, so the event commits or rolls back with it.
 */
export async function recordAuditEvent(input: AuditEventInput, executor: Database = db) {
  await executor.insert(auditEvents).values(auditEventValues(input));
}

/**
 * The same event as one SQL statement that takes its organization and project
 * from the project row, so the scope comes from stored data rather than
 * the caller. `onlyIf` makes the insert conditional, for batches where the
 * change may turn out to be a no-op (an already revoked key).
 */
export function auditEventForProject(
  input: Omit<AuditEventInput, "organizationId" | "projectId"> & {
    readonly projectId: string;
    readonly onlyIf?: SQL;
    /**
     * A jsonb expression merged into the metadata, for facts only the database
     * has (a revoked key's label). Name only non-secret columns in it.
     */
    readonly storedMetadata?: SQL;
    /**
     * Stamp the event when the insert runs (`clock_timestamp()`), not when the
     * statement was built: for changes serialised by a lock, so the log's order
     * is the order they took effect.
     */
    readonly stampedOnWrite?: boolean;
  },
): SQL {
  const values = auditEventValues({ ...input, organizationId: "" });
  const metadata = input.storedMetadata
    ? sql`COALESCE(${input.storedMetadata}, '{}'::jsonb) || ${JSON.stringify(values.metadata)}::jsonb`
    : sql`${JSON.stringify(values.metadata)}::jsonb`;
  return sql`
    INSERT INTO audit_event (
      id, organization_id, project_id, actor_type, actor_user_id, actor_credential_id,
      action, target_type, target_id, metadata_json, created_at
    )
    SELECT ${values.id}, p.organization_id, p.id, ${values.actorType}, ${values.actorUserId}::text,
      ${values.actorCredentialId}::text, ${values.action}, ${values.targetType},
      ${values.targetId}::text, ${metadata},
      ${input.stampedOnWrite ? sql`clock_timestamp()` : sql`${values.createdAt!.toISOString()}::timestamptz`}
    FROM project p
    WHERE p.id = ${input.projectId}
      ${input.onlyIf ? sql`AND ${input.onlyIf}` : sql``}
  `;
}

/**
 * One event per row of `source`, as a statement to put in the same `WITH` as
 * the change that returned those rows: the change and its events are one write
 * on either driver, and a change that did nothing records nothing. `targetId`
 * and `metadata` are expressions over the source; name only non-secret columns.
 */
export function auditEventsFrom(
  input: Pick<AuditEventInput, "organizationId" | "projectId" | "actor" | "action" | "targetType">,
  from: { readonly source: SQL; readonly targetId: SQL; readonly metadata: SQL },
): SQL {
  const values = auditEventValues(input);
  return sql`
    INSERT INTO audit_event (
      id, organization_id, project_id, actor_type, actor_user_id, actor_credential_id,
      action, target_type, target_id, metadata_json
    )
    SELECT gen_random_uuid()::text, ${values.organizationId}, ${values.projectId}::text,
      ${values.actorType}, ${values.actorUserId}::text, ${values.actorCredentialId}::text,
      ${values.action}, ${values.targetType}, ${from.targetId}, ${from.metadata}
    FROM ${from.source}
  `;
}

/**
 * An `onlyIf` for an event batched with a revocation: some row of `table`
 * matching `match` was revoked by this write, at `now`, rather than by an
 * earlier one, so a repeat or a lost race records nothing. Every revocation
 * in the batch stamps the same `now`.
 */
export function revokedInThisWrite(
  table: PgTable & { readonly revokedAt: AnyPgColumn },
  match: SQL | undefined,
  now: Date,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${table}
    WHERE ${match ?? sql`TRUE`} AND ${table.revokedAt} = ${now.toISOString()}::timestamptz
  )`;
}

export const AUDIT_PAGE_SIZE = 50;

/**
 * Where a page ends: the last event's time as the database writes it
 * (`created_at::text`, microseconds), and its id. A millisecond JS Date would
 * skip events stamped within the same millisecond as a page boundary.
 */
export type AuditCursor = { readonly createdAt: string; readonly id: string };

const TIMESTAMP_TEXT =
  /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

export function encodeAuditCursor(cursor: AuditCursor): string {
  return Buffer.from(JSON.stringify([cursor.createdAt, cursor.id])).toString("base64url");
}

export function decodeAuditCursor(value: string | null | undefined): AuditCursor | null {
  if (!value || value.length > 512) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [timestamp, id] = decoded;
    if (typeof timestamp !== "string" || typeof id !== "string" || !id) return null;
    // Postgres's own timestamptz text (`2026-12-07 10:00:00.123401+00`), never SQL.
    if (!TIMESTAMP_TEXT.test(timestamp)) return null;
    return { createdAt: timestamp, id };
  } catch {
    return null;
  }
}

export type AuditEventView = {
  readonly id: string;
  readonly projectId: string | null;
  readonly actorType: AuditActor["type"];
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  readonly actorEmail: string | null;
  readonly actorCredentialId: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly metadata: AuditMetadata;
  readonly createdAt: string;
};

/** One organization's events, newest first, keyset-paginated. */
export async function listAuditEvents(
  organizationId: string,
  options: { readonly cursor?: AuditCursor | null; readonly limit?: number } = {},
): Promise<{ readonly events: AuditEventView[]; readonly nextCursor: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? AUDIT_PAGE_SIZE, 1), 100);
  const cursor = options.cursor;
  const rows = await db
    .select({
      event: auditEvents,
      createdAtText: sql<string>`${auditEvents.createdAt}::text`,
      actorName: user.name,
      actorEmail: user.email,
    })
    .from(auditEvents)
    .leftJoin(user, eq(user.id, auditEvents.actorUserId))
    .where(
      and(
        eq(auditEvents.organizationId, organizationId),
        cursor
          ? or(
              sql`${auditEvents.createdAt} < ${cursor.createdAt}::timestamptz`,
              and(
                sql`${auditEvents.createdAt} = ${cursor.createdAt}::timestamptz`,
                lt(auditEvents.id, cursor.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    events: page.map(({ event, actorName, actorEmail }) => ({
      id: event.id,
      projectId: event.projectId,
      actorType: event.actorType,
      actorUserId: event.actorUserId,
      actorName: actorName ?? null,
      actorEmail: actorEmail ?? null,
      actorCredentialId: event.actorCredentialId,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: event.metadata,
      createdAt: event.createdAt.toISOString(),
    })),
    nextCursor:
      rows.length > limit && last
        ? encodeAuditCursor({ createdAt: last.createdAtText, id: last.event.id })
        : null,
  };
}
