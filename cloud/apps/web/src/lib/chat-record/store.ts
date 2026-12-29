import { and, asc, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { assertOpenHistory } from "@/lib/control-plane/member-history";
import { LimitedHistoryError } from "@/lib/dataset-access/history-error";
import { assistantThreads, chatTurnEvents, chatTurnRecords, projects } from "@/db/schema";
import {
  parseEventBody,
  parseOutcome,
  parseRecordContext,
  type RecordEventInput,
  type StoredRecordEvent,
  type StoredTurnRecord,
} from "./model";
import type { EventRow, RecordRow, RecordTotals } from "./recorder";
import { boundedBody, recordedValue } from "./values";

/**
 * The turn record's Postgres store. No transactions (the Neon HTTP
 * driver has none): the record row is written once, events by `(record, seq)`
 * so a retried flush writes nothing twice, and the totals last.
 */

export async function insertRecord(row: RecordRow) {
  await db
    .insert(chatTurnRecords)
    .values({
      id: row.id,
      projectId: row.projectId,
      threadId: row.threadId ?? null,
      embedThreadId: row.embedThreadId ?? null,
      turnIndex: row.turnIndex,
      surface: row.surface,
      actorKind: row.actor.kind,
      actorId: row.actor.kind === "member" ? row.actor.userId : row.actor.credentialId,
      endUserSubjectHash: row.actor.kind === "end-user" ? row.actor.subjectHash : null,
      tenantId: row.tenantId ?? null,
      assistantRequestId: row.assistantRequestId ?? null,
      releaseIdentity: row.release?.identity ?? null,
      activationRevision: row.release?.activationRevision ?? null,
      draftId: row.draftId ?? null,
      context: row.context as Record<string, unknown>,
      startedAt: row.startedAt,
    })
    .onConflictDoNothing();
}

export async function insertEvents(recordId: string, events: readonly EventRow[]) {
  if (events.length === 0) return;
  await db
    .insert(chatTurnEvents)
    .values(
      events.map((event) => ({
        recordId,
        seq: event.seq,
        kind: event.kind,
        answerId: event.answerId,
        actorId: event.actorId,
        body: event.body,
        at: event.at,
      })),
    )
    .onConflictDoNothing();
}

export async function finishRecord(recordId: string, totals: RecordTotals) {
  await db
    .update(chatTurnRecords)
    .set({
      context: totals.context as Record<string, unknown>,
      outcome: totals.outcome,
      errorCode: totals.errorCode,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      creditMicros: totals.creditMicros,
      durationMs: totals.durationMs,
      completedAt: totals.completedAt,
    })
    .where(eq(chatTurnRecords.id, recordId));
}

/** A member reading records: theirs only, in their project, while the thread lives. */
export type RecordReader = { readonly projectId: string; readonly userId: string };

const recordColumns = {
  id: chatTurnRecords.id,
  projectId: chatTurnRecords.projectId,
  threadId: chatTurnRecords.threadId,
  turnIndex: chatTurnRecords.turnIndex,
  surface: chatTurnRecords.surface,
  actorKind: chatTurnRecords.actorKind,
  actorId: chatTurnRecords.actorId,
  assistantRequestId: chatTurnRecords.assistantRequestId,
  releaseIdentity: chatTurnRecords.releaseIdentity,
  activationRevision: chatTurnRecords.activationRevision,
  draftId: chatTurnRecords.draftId,
  context: chatTurnRecords.context,
  outcome: chatTurnRecords.outcome,
  errorCode: chatTurnRecords.errorCode,
  inputTokens: chatTurnRecords.inputTokens,
  outputTokens: chatTurnRecords.outputTokens,
  creditMicros: chatTurnRecords.creditMicros,
  durationMs: chatTurnRecords.durationMs,
  startedAt: chatTurnRecords.startedAt,
  completedAt: chatTurnRecords.completedAt,
};

/**
 * Records are as private as threads: the
 * thread's owner reads them, in its project, and nobody else, Editors
 * included. A correction sent to the team carries a projected copy instead.
 */
const readableBy = (reader: RecordReader) =>
  and(
    eq(chatTurnRecords.projectId, reader.projectId),
    eq(assistantThreads.userId, reader.userId),
    eq(assistantThreads.projectId, reader.projectId),
  );

async function readEvents(recordId: string): Promise<StoredRecordEvent[]> {
  const rows = await db
    .select()
    .from(chatTurnEvents)
    .where(eq(chatTurnEvents.recordId, recordId))
    .orderBy(asc(chatTurnEvents.seq));
  return rows.map((row) => ({
    seq: row.seq,
    kind: row.kind,
    answerId: row.answerId,
    actorId: row.actorId,
    body: parseEventBody(row.body),
    at: row.at.toISOString(),
  }));
}

type RecordRowRead = {
  id: string;
  projectId: string;
  threadId: string | null;
  turnIndex: number;
  surface: StoredTurnRecord["surface"];
  actorKind: StoredTurnRecord["actorKind"];
  actorId: string;
  assistantRequestId: string | null;
  releaseIdentity: string | null;
  activationRevision: string | null;
  draftId: string | null;
  context: unknown;
  outcome: string | null;
  errorCode: string | null;
  inputTokens: number;
  outputTokens: number;
  creditMicros: number;
  durationMs: number | null;
  startedAt: Date;
  completedAt: Date | null;
};

async function withEvents(row: RecordRowRead): Promise<StoredTurnRecord> {
  return {
    id: row.id,
    projectId: row.projectId,
    threadId: row.threadId,
    turnIndex: row.turnIndex,
    surface: row.surface,
    actorKind: row.actorKind,
    actorId: row.actorId,
    assistantRequestId: row.assistantRequestId,
    releaseIdentity: row.releaseIdentity,
    activationRevision: row.activationRevision,
    draftId: row.draftId,
    context: parseRecordContext(row.context),
    outcome: parseOutcome(row.outcome),
    errorCode: row.errorCode,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    creditMicros: row.creditMicros,
    durationMs: row.durationMs,
    startedAt: row.startedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    events: await readEvents(row.id),
  };
}

/** The record, or null when its turn read data that is closed to the member now. */
async function openTo(reader: RecordReader, record: StoredTurnRecord) {
  try {
    await assertOpenHistory(
      reader,
      record.events.map((event) => event.body),
    );
    return record;
  } catch (error) {
    if (error instanceof LimitedHistoryError) return null;
    throw error;
  }
}

/** One record, for its thread's owner; null for anyone else, or once the thread is gone. */
export async function readRecord(
  reader: RecordReader,
  recordId: string,
): Promise<StoredTurnRecord | null> {
  const [row] = await db
    .select(recordColumns)
    .from(chatTurnRecords)
    .innerJoin(assistantThreads, eq(assistantThreads.id, chatTurnRecords.threadId))
    .where(and(eq(chatTurnRecords.id, recordId), readableBy(reader)))
    .limit(1);
  return row ? openTo(reader, await withEvents(row)) : null;
}

/** The record of the turn that made an answer (`run_query`'s tool_use id), for its owner. */
export async function readRecordByAnswer(
  reader: RecordReader,
  answerId: string,
): Promise<StoredTurnRecord | null> {
  const [row] = await db
    .select(recordColumns)
    .from(chatTurnEvents)
    .innerJoin(chatTurnRecords, eq(chatTurnRecords.id, chatTurnEvents.recordId))
    .innerJoin(assistantThreads, eq(assistantThreads.id, chatTurnRecords.threadId))
    .where(
      and(
        eq(chatTurnEvents.answerId, answerId),
        eq(chatTurnEvents.kind, "answer"),
        readableBy(reader),
      ),
    )
    .limit(1);
  return row ? openTo(reader, await withEvents(row)) : null;
}

/**
 * Where a member's record is, or why they can't read it. Found means the
 * member's own record, in any project of their organization: the project
 * selected in the browser (the cookie) can be another tab's, so it doesn't
 * decide.
 */
export type RecordLocation =
  | { readonly found: true; readonly projectId: string }
  | {
      readonly found: false;
      /**
       * `other-member`: the record is another member's chat's (it says only
       * that, never what the record holds). `not-saved`: the member's chat
       * still shows this answer but no record was stored for it (an answer
       * from before records, a dropped write, or a turn still being written).
       * `missing`: neither, so the chat was deleted or the link is wrong.
       */
      readonly reason: "other-member" | "not-saved" | "missing";
    };

export type RecordMember = { readonly organizationId: string; readonly userId: string };

/** Finds a record by its answer id or its own id within the member's organization. */
export async function locateRecord(
  member: RecordMember,
  where: { readonly answerId: string } | { readonly recordId: string },
): Promise<RecordLocation> {
  const owners = db
    .select({ projectId: chatTurnRecords.projectId, ownerId: assistantThreads.userId })
    .from(chatTurnRecords)
    .innerJoin(assistantThreads, eq(assistantThreads.id, chatTurnRecords.threadId))
    .innerJoin(projects, eq(projects.id, chatTurnRecords.projectId));
  const inOrganization = and(
    eq(projects.organizationId, member.organizationId),
    eq(assistantThreads.projectId, chatTurnRecords.projectId),
  );
  const rows =
    "answerId" in where
      ? await owners
          .innerJoin(chatTurnEvents, eq(chatTurnEvents.recordId, chatTurnRecords.id))
          .where(
            and(
              inOrganization,
              eq(chatTurnEvents.answerId, where.answerId),
              eq(chatTurnEvents.kind, "answer"),
            ),
          )
          .limit(5)
      : await owners.where(and(inOrganization, eq(chatTurnRecords.id, where.recordId))).limit(1);
  const own = rows.find((row) => row.ownerId === member.userId);
  if (own) return { found: true, projectId: own.projectId };
  if (rows.length) return { found: false, reason: "other-member" };
  if (!("answerId" in where)) return { found: false, reason: "missing" };
  // The member's chats keep each answer's id in their turns; ids are [A-Za-z0-9_-], quoted here.
  const [chat] = await db
    .select({ id: assistantThreads.id })
    .from(assistantThreads)
    .innerJoin(projects, eq(projects.id, assistantThreads.projectId))
    .where(
      and(
        eq(projects.organizationId, member.organizationId),
        eq(assistantThreads.userId, member.userId),
        sql`strpos(${assistantThreads.turns}::text, ${`"${where.answerId}"`}) > 0`,
      ),
    )
    .limit(1);
  return { found: false, reason: chat ? "not-saved" : "missing" };
}

/**
 * The one answer an Inbox item is about, for the project's Editors: the
 * question asked and the answer as it was recorded (title, dataset, query,
 * chart). Only the answer that was flagged or sent to the team; nothing else
 * of the member's chat, its trace or its other turns. Null once the chat is
 * deleted (the record goes with it) or for another project's record.
 */
export async function readFlaggedAnswer(
  projectId: string,
  recordId: string,
  answerId: string,
): Promise<{ question: string | null; answer: Record<string, unknown> } | null> {
  const [row] = await db
    .select({ body: chatTurnEvents.body, context: chatTurnRecords.context })
    .from(chatTurnEvents)
    .innerJoin(chatTurnRecords, eq(chatTurnRecords.id, chatTurnEvents.recordId))
    .where(
      and(
        eq(chatTurnEvents.recordId, recordId),
        eq(chatTurnEvents.answerId, answerId),
        eq(chatTurnEvents.kind, "answer"),
        eq(chatTurnRecords.projectId, projectId),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    question: parseRecordContext(row.context).question ?? null,
    answer: parseEventBody(row.body),
  };
}

/**
 * The record of an embedded-chat answer, for the end user it answered:
 *the same project, tenant and usage pseudonym their token gives, so
 * one end user can never report, or learn of, another's answer.
 */
export async function readEndUserRecordByAnswer(
  reader: { readonly projectId: string; readonly tenantId: string; readonly subjectHash: string },
  answerId: string,
): Promise<StoredTurnRecord | null> {
  const [row] = await db
    .select(recordColumns)
    .from(chatTurnEvents)
    .innerJoin(chatTurnRecords, eq(chatTurnRecords.id, chatTurnEvents.recordId))
    .where(
      and(
        eq(chatTurnEvents.answerId, answerId),
        eq(chatTurnEvents.kind, "answer"),
        eq(chatTurnRecords.projectId, reader.projectId),
        eq(chatTurnRecords.surface, "embed"),
        eq(chatTurnRecords.tenantId, reader.tenantId),
        eq(chatTurnRecords.endUserSubjectHash, reader.subjectHash),
      ),
    )
    .limit(1);
  return row ? withEvents(row) : null;
}

/** The record of a request-log entry, and its first answer, for its owner (Logs' Open trace). */
export async function readRecordByRequest(
  reader: RecordReader,
  assistantRequestId: string,
): Promise<{ recordId: string; answerId: string | null } | null> {
  const [row] = await db
    .select({ id: chatTurnRecords.id })
    .from(chatTurnRecords)
    .innerJoin(assistantThreads, eq(assistantThreads.id, chatTurnRecords.threadId))
    .where(and(eq(chatTurnRecords.assistantRequestId, assistantRequestId), readableBy(reader)))
    .limit(1);
  if (!row) return null;
  const [answer] = await db
    .select({ answerId: chatTurnEvents.answerId })
    .from(chatTurnEvents)
    .where(and(eq(chatTurnEvents.recordId, row.id), eq(chatTurnEvents.kind, "answer")))
    .orderBy(asc(chatTurnEvents.seq))
    .limit(1);
  return { recordId: row.id, answerId: answer?.answerId ?? null };
}

/**
 * Appends an outcome event (a chip switch, thumbs, a diagnosis) to a record
 * its reader may read. The next seq is taken in the insert itself; a race
 * with another append retries.
 */
export async function appendOutcomeEvent(
  reader: RecordReader,
  recordId: string,
  event: RecordEventInput,
): Promise<number | null> {
  const [owned] = await db
    .select({ id: chatTurnRecords.id })
    .from(chatTurnRecords)
    .innerJoin(assistantThreads, eq(assistantThreads.id, chatTurnRecords.threadId))
    .where(and(eq(chatTurnRecords.id, recordId), readableBy(reader)))
    .limit(1);
  if (!owned) return null;
  return appendEvent(recordId, event);
}

/** Appends an event to a record the caller already checked; the seq is the next free one. */
export async function appendEvent(recordId: string, event: RecordEventInput) {
  const body = boundedBody(recordedValue(event.body) as Record<string, unknown>);
  for (let attempt = 0; attempt < 5; attempt++) {
    const inserted = await db.execute<{ seq: number }>(sql`
      INSERT INTO chat_turn_event (record_id, seq, kind, answer_id, actor_id, body, at)
      SELECT ${recordId}, COALESCE(MAX(seq), 0) + 1, ${event.kind}, ${event.answerId ?? null},
        ${event.actorId ?? null}, ${JSON.stringify(body)}::jsonb, ${(event.at ?? new Date()).toISOString()}::timestamptz
      FROM chat_turn_event WHERE record_id = ${recordId}
      ON CONFLICT DO NOTHING
      RETURNING seq
    `);
    const seq = inserted.rows[0]?.seq;
    if (typeof seq === "number") return seq;
  }
  throw new Error("The record event could not be appended.");
}
