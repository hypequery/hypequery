import { and, count, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/db";
import {
  answerFeedback,
  chatTurnRecords,
  deploymentDrafts,
  user,
  verifiedAnswers,
} from "@/db/schema";
import type { ReadingCorrection } from "@hypequery/embed/internal/ui";
import type { SettledReading } from "./resolver/index";
import { normalName } from "./resolver/text";

/**
 * Corrections and verified answers. Feedback is hidden from the chat
 * and numbered per project; a verified answer is what a correction or an
 * Editor's confirmation settles, and only active ones change answers, through
 * the resolver, where a person can see and remove them.
 */

export type FeedbackKind = "thumbs-up" | "thumbs-down" | "flag" | "correction";
export type FeedbackStatus = ReadingCorrection["status"];
export type FeedbackOrigin = "feedback" | "diagnosis" | "team" | "staged";

export type Pin = { readonly phrase: string; readonly target: string };

export const normaliseQuestion = (question: string) =>
  normalName(question.replace(/[^\p{L}\p{N}\s_.-]/gu, " "));

/** A new feedback row, numbered after the project's last one; a race retries. */
export async function createFeedback(input: {
  readonly projectId: string;
  readonly recordId: string | null;
  readonly answerId: string;
  /** The member who sent it; null for a customer's end user, who has no member account. */
  readonly authorUserId: string | null;
  /** The customer an end user's flag came from, from their verified token. */
  readonly tenantId?: string | null;
  readonly kind: FeedbackKind;
  readonly nodeId?: string | null;
  readonly text?: string | null;
  readonly summary?: Record<string, unknown> | null;
  readonly diagnosis?: Record<string, unknown> | null;
  /** A correction sent to the team: the projected trace, part and proposed change. */
  readonly trace?: Record<string, unknown> | null;
  /** How it came about (see `answerFeedback.origin`); a thumb or a flag by default. */
  readonly origin?: FeedbackOrigin;
  /** Its sender sent it to the team, told the team sees the question and the answer. */
  readonly shared?: boolean;
  readonly status?: FeedbackStatus;
}): Promise<{ id: string; number: number }> {
  const id = crypto.randomUUID();
  for (let attempt = 0; attempt < 5; attempt++) {
    const inserted = await db.execute<{ number: number }>(sql`
      INSERT INTO answer_feedback
        (id, project_id, number, record_id, answer_id, author_user_id, tenant_id, kind, node_id,
         text, summary, diagnosis, trace, origin, shared_at, status)
      SELECT ${id}, ${input.projectId}, COALESCE(MAX(number), 0) + 1, ${input.recordId},
        ${input.answerId}, ${input.authorUserId}, ${input.tenantId ?? null}, ${input.kind},
        ${input.nodeId ?? null},
        ${input.text ?? null},
        ${input.summary ? JSON.stringify(input.summary) : null}::jsonb,
        ${input.diagnosis ? JSON.stringify(input.diagnosis) : null}::jsonb,
        ${input.trace ? JSON.stringify(input.trace) : null}::jsonb,
        ${input.origin ?? "feedback"},
        ${input.shared ? sql`now()` : null},
        ${input.status ?? "open"}
      FROM answer_feedback WHERE project_id = ${input.projectId}
      ON CONFLICT (project_id, number) DO NOTHING
      RETURNING number
    `);
    const number = inserted.rows[0]?.number;
    if (typeof number === "number") return { id, number };
  }
  throw new Error("The feedback could not be numbered.");
}

/** The answer's open correction, the one a diagnosis, preview or fix moves along. */
export async function currentCorrection(projectId: string, answerId: string) {
  const [row] = await db
    .select()
    .from(answerFeedback)
    .where(
      and(
        eq(answerFeedback.projectId, projectId),
        eq(answerFeedback.answerId, answerId),
        inArray(answerFeedback.kind, ["correction", "flag", "thumbs-down"]),
      ),
    )
    .orderBy(desc(answerFeedback.number))
    .limit(1);
  return row ?? null;
}

/** Records a diagnosis on the answer's correction, opening one when there is none. */
export async function recordDiagnosis(input: {
  readonly projectId: string;
  readonly recordId: string;
  readonly answerId: string;
  readonly userId: string;
  readonly nodeId?: string;
  readonly text?: string;
  readonly summary?: Record<string, unknown>;
  readonly diagnosis: Record<string, unknown>;
}) {
  const current = await currentCorrection(input.projectId, input.answerId);
  if (current && (current.status === "open" || current.status === "previewed")) {
    await db
      .update(answerFeedback)
      .set({
        kind: "correction",
        ...(current.origin === "feedback" ? { origin: "diagnosis" as const } : {}),
        diagnosis: input.diagnosis,
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        ...(input.text ? { text: input.text, sharedAt: current.sharedAt ?? new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(answerFeedback.id, current.id));
    return { id: current.id, number: current.number };
  }
  return createFeedback({
    projectId: input.projectId,
    recordId: input.recordId,
    answerId: input.answerId,
    authorUserId: input.userId,
    kind: "correction",
    origin: "diagnosis",
    // "Report a problem" with the member's words: they were told the team sees it.
    shared: Boolean(input.text),
    nodeId: input.nodeId ?? null,
    text: input.text ?? null,
    summary: input.summary ?? null,
    diagnosis: input.diagnosis,
  });
}

/** Moves the answer's correction along; never backwards from a draft or a release. */
export async function advanceCorrection(
  projectId: string,
  answerId: string,
  next:
    | { status: "previewed" }
    | {
        status: "inDraft";
        draftId: string;
        draftName?: string;
        verifiedAnswerId?: string;
        correctedQuery?: Record<string, unknown>;
        /** The change saved into the draft: the row is then an Editor's own, staged. */
        fix?: Record<string, unknown>;
      },
) {
  const current = await currentCorrection(projectId, answerId);
  if (!current || current.status === "released" || current.status === "dismissed") return null;
  if (next.status === "previewed" && current.status !== "open") return current;
  await db
    .update(answerFeedback)
    .set({
      status: next.status,
      ...(next.status === "inDraft"
        ? {
            draftId: next.draftId,
            ...(next.draftName ? { draftName: next.draftName } : {}),
            ...(next.verifiedAnswerId ? { verifiedAnswerId: next.verifiedAnswerId } : {}),
            ...(next.correctedQuery ? { correctedQuery: next.correctedQuery } : {}),
            ...(next.fix ? { fix: next.fix, origin: "staged" as const } : {}),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(answerFeedback.id, current.id));
  return current;
}

/**
 * After a draft is published (promoteDraft): its corrections are released in
 * the new version, and the verified answers they settled become active. One
 * atomic statement, keyed on the draft; no event bus.
 */
export async function releaseDraftCorrections(input: {
  readonly projectId: string;
  readonly draftId: string;
  readonly version: number;
  readonly releaseIdentity: string;
}) {
  // One statement makes the correction and its matcher visible together. It also retires the
  // previous live matcher only after the pending replacement has activated.
  const result = await db.execute<{ count: number }>(sql`
    WITH released AS (
      UPDATE answer_feedback
      SET status = 'released', released_in = ${input.version}, updated_at = now()
      WHERE project_id = ${input.projectId} AND draft_id = ${input.draftId}
        AND status = 'inDraft'
      RETURNING verified_answer_id
    ), activated AS (
      UPDATE verified_answer
      SET status = 'active', release_identity = ${input.releaseIdentity}
      WHERE project_id = ${input.projectId} AND status = 'pending-release'
        AND id IN (
          SELECT verified_answer_id FROM released WHERE verified_answer_id IS NOT NULL
        )
      RETURNING id, normalised_question
    ), removed AS (
      UPDATE verified_answer AS prior
      SET status = 'removed', removed_at = now()
      WHERE prior.project_id = ${input.projectId} AND prior.status = 'active'
        AND prior.id NOT IN (SELECT id FROM activated)
        AND prior.normalised_question IN (SELECT normalised_question FROM activated)
      RETURNING prior.id
    )
    SELECT count(*)::integer AS count FROM released
  `);
  return result.rows[0]?.count ?? 0;
}

/** A verified answer: active at once (a confirmation), or waiting for its fix's release. */
export async function verifyAnswer(input: {
  readonly projectId: string;
  readonly question: string;
  readonly dataset: string;
  readonly query: Record<string, unknown>;
  readonly pins: readonly Pin[];
  readonly source: Record<string, unknown> & {
    readonly kind: "correction" | "confirmation" | "manual";
  };
  readonly status: "active" | "pending-release";
  readonly releaseIdentity: string | null;
  readonly userId: string;
}) {
  const normalisedQuestion = normaliseQuestion(input.question);
  // A pending correction must not disable the reading Production still uses. It replaces only
  // another pending correction; releaseDraftCorrections retires the active one atomically when
  // this replacement becomes active. An immediate confirmation replaces both kinds now.
  const replacedStatuses =
    input.status === "pending-release"
      ? (["pending-release"] as const)
      : (["active", "pending-release"] as const);
  await db
    .update(verifiedAnswers)
    .set({ status: "removed", removedAt: new Date(), removedByUserId: input.userId })
    .where(
      and(
        eq(verifiedAnswers.projectId, input.projectId),
        eq(verifiedAnswers.normalisedQuestion, normalisedQuestion),
        inArray(verifiedAnswers.status, replacedStatuses),
      ),
    );
  const [row] = await db
    .insert(verifiedAnswers)
    .values({
      projectId: input.projectId,
      question: input.question.slice(0, 500),
      normalisedQuestion,
      dataset: input.dataset,
      query: input.query,
      interpretation: { pins: input.pins },
      source: input.source,
      asOf: new Date().toISOString().slice(0, 10),
      releaseIdentity: input.releaseIdentity,
      status: input.status,
      createdByUserId: input.userId,
    })
    .returning({ id: verifiedAnswers.id });
  return row!.id;
}

/**
 * The project's active verified answers as the resolver reads them. A field
 * the live release no longer has makes its answer stale, here, as the index
 * is built; stale ones are marked so the Corrections list says so.
 */
export async function settledReadings(
  projectId: string,
  hasField: (target: string) => boolean,
): Promise<SettledReading[]> {
  const rows = await db
    .select({
      id: verifiedAnswers.id,
      question: verifiedAnswers.question,
      interpretation: verifiedAnswers.interpretation,
      source: verifiedAnswers.source,
      number: answerFeedback.number,
    })
    .from(verifiedAnswers)
    .leftJoin(answerFeedback, eq(answerFeedback.verifiedAnswerId, verifiedAnswers.id))
    .where(and(eq(verifiedAnswers.projectId, projectId), eq(verifiedAnswers.status, "active")));
  const stale: string[] = [];
  const readings: SettledReading[] = [];
  for (const row of rows) {
    const pins = ((row.interpretation as { pins?: Pin[] }).pins ?? []).filter(
      (pin) => typeof pin.phrase === "string" && typeof pin.target === "string",
    );
    if (pins.some((pin) => !hasField(pin.target))) {
      stale.push(row.id);
      continue;
    }
    const kind = (row.source as { kind?: string }).kind;
    for (const pin of pins)
      readings.push({
        id: row.id,
        source: kind === "confirmation" || kind === "manual" ? kind : "correction",
        question: row.question,
        phrase: pin.phrase,
        target: pin.target,
        ...(row.number !== null ? { number: row.number } : {}),
      });
  }
  if (stale.length)
    await db
      .update(verifiedAnswers)
      .set({ status: "stale" })
      .where(and(eq(verifiedAnswers.projectId, projectId), inArray(verifiedAnswers.id, stale)))
      .catch(() => undefined);
  return readings;
}

/** Where the answer's latest correction stands, for its card ("Correction #12 · in draft"). */
export async function correctionOf(
  projectId: string,
  answerId: string,
): Promise<ReadingCorrection | null> {
  const row = await currentCorrection(projectId, answerId);
  if (!row || row.kind !== "correction") return null;
  return {
    number: row.number,
    status: row.status,
    ...(row.draftName ? { draftName: row.draftName } : {}),
    ...(row.releasedIn !== null ? { releasedIn: row.releasedIn } : {}),
  };
}

/**
 * The feedback the Inbox lists: only what its sender sent to the team
 * (`shared_at`). Thumbs are signals, never sent; an Editor's own correction
 * saved into a draft (`staged`) is already acted on.
 */
const INBOX_KINDS = ["correction", "flag", "thumbs-down"] as const;
/** Feedback still waiting for someone, or for its draft to publish. */
export const OPEN_FEEDBACK: readonly FeedbackStatus[] = ["open", "previewed", "inDraft"];
/** Released with its draft, or closed by hand. */
export const CLOSED_FEEDBACK: readonly FeedbackStatus[] = ["released", "noChange", "dismissed"];

const closer = alias(user, "feedback_closer");

/**
 * The Inbox's feedback (Editors): newest first, with who flagged it and who
 * closed it. What it carries is the summary (question and answer title), the
 * member's words and the diagnosis; never the member's trace.
 */
export async function listCorrections(
  projectId: string,
  limit = 100,
  statuses?: readonly FeedbackStatus[],
) {
  const rows = await db
    .select({
      id: answerFeedback.id,
      number: answerFeedback.number,
      kind: answerFeedback.kind,
      status: answerFeedback.status,
      nodeId: answerFeedback.nodeId,
      text: answerFeedback.text,
      summary: answerFeedback.summary,
      diagnosis: answerFeedback.diagnosis,
      trace: answerFeedback.trace,
      fix: answerFeedback.fix,
      origin: answerFeedback.origin,
      recordId: answerFeedback.recordId,
      draftId: answerFeedback.draftId,
      draftName: answerFeedback.draftName,
      releasedIn: answerFeedback.releasedIn,
      answerId: answerFeedback.answerId,
      tenantId: answerFeedback.tenantId,
      createdAt: answerFeedback.createdAt,
      updatedAt: answerFeedback.updatedAt,
      closedAt: answerFeedback.closedAt,
      authorName: user.name,
      authorEmail: user.email,
      closedByName: closer.name,
      closedByEmail: closer.email,
    })
    .from(answerFeedback)
    .leftJoin(user, eq(user.id, answerFeedback.authorUserId))
    .leftJoin(closer, eq(closer.id, answerFeedback.closedByUserId))
    .where(
      and(
        eq(answerFeedback.projectId, projectId),
        inArray(answerFeedback.kind, INBOX_KINDS),
        ne(answerFeedback.origin, "staged"),
        isNotNull(answerFeedback.sharedAt),
        statuses ? inArray(answerFeedback.status, statuses) : undefined,
      ),
    )
    .orderBy(desc(answerFeedback.number))
    .limit(limit);
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  }));
}

/** How many of the project's feedback items are open, for the Inbox's count. */
export async function countOpenFeedback(projectId: string): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(answerFeedback)
    .where(
      and(
        eq(answerFeedback.projectId, projectId),
        inArray(answerFeedback.kind, INBOX_KINDS),
        ne(answerFeedback.origin, "staged"),
        isNotNull(answerFeedback.sharedAt),
        inArray(answerFeedback.status, OPEN_FEEDBACK),
      ),
    );
  return Number(row?.count ?? 0);
}

/** Which answer an Inbox feedback item is about, in the project; null when it isn't one. */
export async function feedbackAnswerRef(projectId: string, id: string) {
  const [row] = await db
    .select({
      recordId: answerFeedback.recordId,
      answerId: answerFeedback.answerId,
      tenantId: answerFeedback.tenantId,
    })
    .from(answerFeedback)
    .where(
      and(
        eq(answerFeedback.projectId, projectId),
        eq(answerFeedback.id, id),
        inArray(answerFeedback.kind, INBOX_KINDS),
        ne(answerFeedback.origin, "staged"),
        isNotNull(answerFeedback.sharedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Closes an open feedback item by hand (the Inbox): "No change needed" or
 * "Dismiss", with who and when. A fix it had waiting in a draft no longer
 * settles its question when that draft publishes. One statement; false when
 * the item isn't open in the project.
 */
export async function closeFeedback(input: {
  readonly projectId: string;
  readonly id: string;
  readonly userId: string;
  readonly status: "noChange" | "dismissed";
}): Promise<boolean> {
  const result = await db.execute<{ count: number }>(sql`
    WITH closed AS (
      UPDATE answer_feedback
      SET status = ${input.status}, closed_by_user_id = ${input.userId}, closed_at = now(),
        updated_at = now()
      WHERE project_id = ${input.projectId} AND id = ${input.id}
        AND kind IN ('correction', 'flag', 'thumbs-down') AND origin <> 'staged'
        AND shared_at IS NOT NULL
        AND status IN ('open', 'previewed', 'inDraft')
      RETURNING verified_answer_id
    ), removed AS (
      UPDATE verified_answer
      SET status = 'removed', removed_at = now(), removed_by_user_id = ${input.userId}
      WHERE project_id = ${input.projectId} AND status = 'pending-release'
        AND id IN (SELECT verified_answer_id FROM closed WHERE verified_answer_id IS NOT NULL)
      RETURNING id
    )
    SELECT count(*)::integer AS count FROM closed
  `);
  return (result.rows[0]?.count ?? 0) > 0;
}

/**
 * "Start a draft" from the Inbox: the item is in that draft, so publishing
 * the draft releases it (releaseDraftCorrections). False when the item isn't
 * open, or the draft isn't a live draft of the project.
 */
export async function trackFeedbackInDraft(input: {
  readonly projectId: string;
  readonly id: string;
  readonly draftId: string;
}): Promise<boolean> {
  const [draft] = await db
    .select({ id: deploymentDrafts.id, name: deploymentDrafts.name })
    .from(deploymentDrafts)
    .where(
      and(
        eq(deploymentDrafts.projectId, input.projectId),
        eq(deploymentDrafts.id, input.draftId),
        isNull(deploymentDrafts.archivedAt),
      ),
    )
    .limit(1);
  if (!draft) return false;
  const updated = await db
    .update(answerFeedback)
    .set({ status: "inDraft", draftId: draft.id, draftName: draft.name, updatedAt: new Date() })
    .where(
      and(
        eq(answerFeedback.projectId, input.projectId),
        eq(answerFeedback.id, input.id),
        inArray(answerFeedback.kind, INBOX_KINDS),
        ne(answerFeedback.origin, "staged"),
        isNotNull(answerFeedback.sharedAt),
        inArray(answerFeedback.status, ["open", "previewed"]),
      ),
    )
    .returning({ id: answerFeedback.id });
  return updated.length > 0;
}

/** The project's verified answers that still count or wait: for the Corrections list. */
export async function listVerifiedAnswers(projectId: string) {
  const rows = await db
    .select({
      id: verifiedAnswers.id,
      question: verifiedAnswers.question,
      dataset: verifiedAnswers.dataset,
      interpretation: verifiedAnswers.interpretation,
      source: verifiedAnswers.source,
      status: verifiedAnswers.status,
      asOf: verifiedAnswers.asOf,
      createdAt: verifiedAnswers.createdAt,
      authorName: user.name,
      authorEmail: user.email,
    })
    .from(verifiedAnswers)
    .leftJoin(user, eq(user.id, verifiedAnswers.createdByUserId))
    .where(
      and(
        eq(verifiedAnswers.projectId, projectId),
        inArray(verifiedAnswers.status, ["active", "pending-release", "stale"]),
      ),
    )
    .orderBy(desc(verifiedAnswers.createdAt));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

/**
 * A draft went without publishing (deleted): the feedback waiting in it is
 * open again, with no draft, and the verified answers its fixes would have
 * settled are removed. One statement; the number of items reopened.
 */
export async function reopenDraftFeedback(input: {
  readonly projectId: string;
  readonly draftId: string;
}): Promise<number> {
  const result = await db.execute<{ count: number }>(sql`
    WITH waiting AS (
      SELECT id, verified_answer_id FROM answer_feedback
      WHERE project_id = ${input.projectId} AND draft_id = ${input.draftId} AND status = 'inDraft'
    ), reopened AS (
      UPDATE answer_feedback f
      SET status = 'open', draft_id = NULL, draft_name = NULL, verified_answer_id = NULL,
        corrected_query = NULL, fix = NULL, updated_at = now()
      FROM waiting WHERE f.id = waiting.id
      RETURNING f.id
    ), removed AS (
      UPDATE verified_answer
      SET status = 'removed', removed_at = now()
      WHERE project_id = ${input.projectId} AND status = 'pending-release'
        AND id IN (SELECT verified_answer_id FROM waiting WHERE verified_answer_id IS NOT NULL)
      RETURNING id
    )
    SELECT count(*)::integer AS count FROM reopened
  `);
  return result.rows[0]?.count ?? 0;
}

/** Removes a verified answer: it no longer changes answers. */
export async function removeVerifiedAnswer(projectId: string, id: string, userId: string) {
  const removed = await db
    .update(verifiedAnswers)
    .set({ status: "removed", removedAt: new Date(), removedByUserId: userId })
    .where(
      and(
        eq(verifiedAnswers.projectId, projectId),
        eq(verifiedAnswers.id, id),
        inArray(verifiedAnswers.status, ["active", "pending-release", "stale"]),
      ),
    )
    .returning({ id: verifiedAnswers.id });
  return removed.length > 0;
}

/**
 * What deleting chats does to what their members sent (decision 0014): the
 * feedback keeps its number, status and answer title, but loses the member's
 * words, their question and the trace; a request keeps its words but loses
 * its trace. Every path that deletes a Production chat runs it first.
 */
export function blankThreadsSql(threadIds: SQL) {
  return sql`
    WITH blanked AS (
      UPDATE answer_feedback SET text = NULL, trace = NULL,
        summary = CASE WHEN summary IS NULL THEN NULL ELSE summary - 'question' END
      WHERE record_id IN (SELECT id FROM chat_turn_record WHERE thread_id IN (${threadIds}))
      RETURNING id
    )
    UPDATE metric_request SET trace_json = NULL
    WHERE trace_json IS NOT NULL AND thread_id IN (${threadIds})
  `;
}

/** Deleting a thread keeps its feedback's number and status, and blanks what the member sent. */
export async function blankThreadFeedback(threadId: string) {
  await db.execute(blankThreadsSql(sql`${threadId}`));
}

/** What a sender sees on an answer they sent to the team, by where it stands. */
export function replyLine(status: string): string | null {
  switch (status) {
    case "noChange":
      return "Reviewed by your team: the answer is right";
    case "dismissed":
      return "Reviewed by your team: won't change";
    case "inDraft":
    case "previewed":
      return "Your team is fixing this";
    case "released":
      return "Fixed and published";
    case "open":
      return "Sent to your team";
    default:
      return null;
  }
}

/**
 * The team's reply on each answer in a chat that its author sent to the team
 * (decision 0014): the latest sent item per answer, as one line for its
 * card. Only the author's own sent items; thumbs and unsent flags never show.
 */
export async function sentRepliesInThread(
  owner: { readonly projectId: string; readonly userId: string },
  threadId: string,
): Promise<Record<string, string>> {
  const rows = await db
    .select({
      answerId: answerFeedback.answerId,
      status: answerFeedback.status,
      number: answerFeedback.number,
    })
    .from(answerFeedback)
    .innerJoin(chatTurnRecords, eq(chatTurnRecords.id, answerFeedback.recordId))
    .where(
      and(
        eq(answerFeedback.projectId, owner.projectId),
        eq(answerFeedback.authorUserId, owner.userId),
        eq(chatTurnRecords.threadId, threadId),
        isNotNull(answerFeedback.sharedAt),
        ne(answerFeedback.origin, "staged"),
      ),
    )
    .orderBy(desc(answerFeedback.number));
  const replies: Record<string, string> = {};
  for (const row of rows) {
    if (replies[row.answerId] !== undefined) continue;
    const line = replyLine(row.status);
    if (line) replies[row.answerId] = line;
  }
  return replies;
}
