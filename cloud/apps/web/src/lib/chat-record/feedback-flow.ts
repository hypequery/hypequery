import { eq } from "drizzle-orm";

import { db } from "@/db";
import { answerFeedback } from "@/db/schema";
import {
  advanceCorrection,
  createFeedback,
  currentCorrection,
  OPEN_FEEDBACK,
  removeVerifiedAnswer,
  verifyAnswer,
  type Pin,
} from "./feedback";
import { fixField, queryWithFix, type Fix } from "./fix";
import type { StoredTurnRecord } from "./model";
import { readingOf } from "./reading";

/** The answer in a record: its dataset, query and title, as the turn stored it. */
export function recordedAnswer(record: StoredTurnRecord, answerId: string) {
  const body = record.events.find(
    (event) => event.kind === "answer" && event.answerId === answerId,
  )?.body;
  if (!body || typeof body.dataset !== "string" || !body.query || typeof body.query !== "object")
    return null;
  return {
    dataset: body.dataset,
    title: typeof body.title === "string" ? body.title : undefined,
    query: body.query as Record<string, unknown>,
  };
}

/** What a correction shows Editors, who can't read the member's trace: the question and title. */
export function feedbackSummary(record: StoredTurnRecord, answerId: string) {
  const answer = recordedAnswer(record, answerId);
  return {
    ...(record.context.question ? { question: record.context.question.slice(0, 500) } : {}),
    ...(answer?.title ? { title: answer.title } : {}),
    ...(answer?.dataset ? { dataset: answer.dataset } : {}),
  };
}

/** The readings an answer pins: each asked-for phrase and the field it was read as. */
export function pinsOf(record: StoredTurnRecord, answerId: string): Pin[] {
  const answer = recordedAnswer(record, answerId);
  const reading = readingOf(record, answerId, { scores: false });
  if (!answer || !reading) return [];
  return reading.parts.flatMap((part) => {
    const field = part.id.match(/^(?:measure|dimension):(.+)$/)?.[1];
    return part.phrase && field && (part.state === "plain" || part.state === "two-readings")
      ? [{ phrase: part.phrase, target: `field:${answer.dataset}.${field}` }]
      : [];
  });
}

/**
 * "Open draft with fix" landed: the answer's correction is in that
 * draft, and the verified answer it settles (the question with the fix's
 * reading) waits for the draft's release; `promoteDraft` makes it active.
 */
export async function trackFixInDraft(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly record: StoredTurnRecord;
  readonly answerId: string;
  readonly partId?: string | undefined;
  readonly fix: Fix;
  readonly draftId: string;
  readonly draftName: string;
}) {
  const answer = recordedAnswer(input.record, input.answerId);
  const field = fixField(input.fix);
  const phrase = readingOf(input.record, input.answerId, { scores: false })?.parts.find(
    (part) => part.id === input.partId,
  )?.phrase;
  const corrected = answer
    ? queryWithFix(answer.query as never, answer.dataset, input.partId, input.fix)
    : null;
  let correction = await currentCorrection(input.projectId, input.answerId);
  correction ??= await createFeedback({
    projectId: input.projectId,
    recordId: input.record.id,
    answerId: input.answerId,
    authorUserId: input.userId,
    kind: "correction",
    origin: "staged",
    nodeId: input.partId ?? null,
    summary: feedbackSummary(input.record, input.answerId),
  }).then((created) => ({ ...created }) as never);
  const question = input.record.context.question;
  const verifiedAnswerId =
    answer && field && phrase && question
      ? await verifyAnswer({
          projectId: input.projectId,
          question,
          dataset: answer.dataset,
          query: (corrected ?? answer.query) as Record<string, unknown>,
          pins: [{ phrase, target: `field:${field.dataset}.${field.field}` }],
          source: {
            kind: "correction",
            feedbackId: (correction as { id: string }).id,
            recordId: input.record.id,
            answerId: input.answerId,
          },
          status: "pending-release",
          releaseIdentity: null,
          userId: input.userId,
        })
      : undefined;
  await advanceCorrection(input.projectId, input.answerId, {
    status: "inDraft",
    draftId: input.draftId,
    draftName: input.draftName,
    ...(verifiedAnswerId ? { verifiedAnswerId } : {}),
    ...(corrected ? { correctedQuery: corrected as Record<string, unknown> } : {}),
    fix: input.fix as unknown as Record<string, unknown>,
  });
}

/**
 * Undo of a correction saved into a draft: the answer's correction is open
 * again, and the verified answer waiting on that draft's release is removed.
 */
export async function untrackFixInDraft(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly answerId: string;
}) {
  const correction = await currentCorrection(input.projectId, input.answerId);
  if (correction?.status !== "inDraft") return;
  if (correction.verifiedAnswerId)
    await removeVerifiedAnswer(input.projectId, correction.verifiedAnswerId, input.userId);
  await db
    .update(answerFeedback)
    .set({
      status: "open",
      draftId: null,
      draftName: null,
      verifiedAnswerId: null,
      correctedQuery: null,
      fix: null,
      updatedAt: new Date(),
    })
    .where(eq(answerFeedback.id, correction.id));
}

/**
 * "Send to the team": an Analyst's correction, as answer feedback the
 * Inbox lists, so a draft started from it is released when it publishes.
 * Records stay private to their chat, so it carries a projected copy of the
 * answer's trace with the part and proposed change:
 * that copy is all another member sees. The answer's open
 * feedback (the flag the chat diagnosed) becomes the correction; otherwise a
 * new one is numbered.
 */
export async function sendCorrectionToTeam(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly record: StoredTurnRecord;
  readonly answerId: string;
  readonly partId?: string | undefined;
  readonly note?: string | undefined;
  readonly trace: Record<string, unknown>;
}): Promise<{ id: string; number: number }> {
  const current = await currentCorrection(input.projectId, input.answerId);
  if (current && OPEN_FEEDBACK.includes(current.status)) {
    await db
      .update(answerFeedback)
      .set({
        kind: "correction",
        origin: "team",
        sharedAt: new Date(),
        trace: input.trace,
        ...(input.note ? { text: input.note } : {}),
        ...(input.partId ? { nodeId: input.partId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(answerFeedback.id, current.id));
    return { id: current.id, number: current.number };
  }
  return createFeedback({
    projectId: input.projectId,
    recordId: input.record.id,
    answerId: input.answerId,
    authorUserId: input.userId,
    kind: "correction",
    origin: "team",
    shared: true,
    nodeId: input.partId ?? null,
    text: input.note ?? null,
    summary: feedbackSummary(input.record, input.answerId),
    trace: input.trace,
  });
}

/**
 * A thumb or a flag on an answer: a numbered feedback row, hidden
 * from the chat. An Editor's thumbs-up also verifies the reading at once: it
 * only backs a reading already in the release, so it needs no draft, and it
 * shows in the answer's Explain panel, where an Editor can remove it.
 */
export async function recordAnswerFeedback(input: {
  readonly projectId: string;
  readonly userId: string;
  readonly editor: boolean;
  readonly record: StoredTurnRecord;
  readonly answerId: string;
  readonly kind: "thumbs-up" | "thumbs-down" | "flag";
  readonly nodeId?: string;
  readonly text?: string;
}): Promise<{ number: number; verified: boolean }> {
  const feedback = await createFeedback({
    projectId: input.projectId,
    recordId: input.record.id,
    answerId: input.answerId,
    authorUserId: input.userId,
    kind: input.kind,
    nodeId: input.nodeId ?? null,
    text: input.text ?? null,
    summary: feedbackSummary(input.record, input.answerId),
  });
  if (input.kind !== "thumbs-up" || !input.editor)
    return { number: feedback.number, verified: false };
  const answer = recordedAnswer(input.record, input.answerId);
  const pins = pinsOf(input.record, input.answerId);
  const question = input.record.context.question;
  if (!answer || !question || !pins.length) return { number: feedback.number, verified: false };
  const verifiedId = await verifyAnswer({
    projectId: input.projectId,
    question,
    dataset: answer.dataset,
    query: answer.query,
    pins,
    source: {
      kind: "confirmation",
      feedbackId: feedback.id,
      recordId: input.record.id,
      answerId: input.answerId,
    },
    status: "active",
    releaseIdentity: input.record.releaseIdentity,
    userId: input.userId,
  });
  await db
    .update(answerFeedback)
    .set({ verifiedAnswerId: verifiedId })
    .where(eq(answerFeedback.id, feedback.id));
  return { number: feedback.number, verified: true };
}
