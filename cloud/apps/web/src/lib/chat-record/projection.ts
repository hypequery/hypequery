import type { AnswerReading } from "@hypequery/embed/internal/ui";

import type { StoredTurnRecord } from "./model";
import { readingOf } from "./reading";

/** A projected record is at most this big, as JSON: what a prompt or a request to the team carries. */
export const MAX_PROJECTION_BYTES = 16 * 1024;

/**
 * A flagged answer's record, projected: what the diagnose step reads
 * and what a correction sent to the team carries, since records themselves
 * are as private as threads. The question, the reading part by part, every
 * query attempt, the interpretation and what the turn ran with; no rows, no
 * prompt text, no tokens.
 */
export type ProjectedRecord = {
  readonly recordId: string;
  readonly answerId: string;
  readonly turnIndex: number;
  readonly question?: string;
  readonly title?: string;
  readonly dataset?: string;
  readonly query?: unknown;
  readonly reading: AnswerReading | null;
  readonly attempts: readonly Record<string, unknown>[];
  readonly interpretation?: unknown;
  readonly release?: string | null;
  readonly turnsInWindow?: readonly number[];
  readonly cut?: boolean;
};

const pick = (body: Readonly<Record<string, unknown>>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((key) => key in body).map((key) => [key, body[key]]));

export function projectRecord(
  record: StoredTurnRecord,
  answerId: string,
  options: { readonly scores: boolean },
): ProjectedRecord {
  const answer = record.events.find(
    (event) => event.kind === "answer" && event.answerId === answerId,
  )?.body;
  const interpretation = record.events.find(
    (event) =>
      event.kind === "interpretation" &&
      (event.body as { toolUseId?: string }).toolUseId === answerId,
  )?.body;
  const projected: ProjectedRecord = {
    recordId: record.id,
    answerId,
    turnIndex: record.turnIndex,
    ...(record.context.question ? { question: record.context.question } : {}),
    ...(answer?.title ? { title: String(answer.title) } : {}),
    ...(answer?.dataset ? { dataset: String(answer.dataset) } : {}),
    ...(answer?.query ? { query: answer.query } : {}),
    reading: readingOf(record, answerId, options),
    attempts: record.events
      .filter((event) => event.kind === "query.attempt")
      .map((event) =>
        pick(event.body, ["attempt", "display", "dataset", "query", "outcome", "code", "message"]),
      ),
    ...(interpretation?.interpretation ? { interpretation: interpretation.interpretation } : {}),
    release: record.releaseIdentity,
    ...(record.context.history ? { turnsInWindow: record.context.history.turnsInWindow } : {}),
  };
  if (JSON.stringify(projected).length <= MAX_PROJECTION_BYTES) return projected;
  // Too big: queries go first, the reading stays.
  const lean: ProjectedRecord = {
    ...projected,
    attempts: projected.attempts.map((attempt) => pick(attempt, ["attempt", "outcome", "code"])),
    cut: true,
  };
  return JSON.stringify(lean).length <= MAX_PROJECTION_BYTES
    ? lean
    : { ...lean, attempts: [], query: undefined };
}
