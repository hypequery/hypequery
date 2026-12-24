import type { AnswerReadings, ReadingPart } from "@hypequery/embed/internal/ui";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";

const path = (answerId: string, rest = "") =>
  `/api/assistant/answers/${encodeURIComponent(answerId)}/record${rest}`;

/** Appends an outcome event to the answer's record; resolves with what to tell the member. */
export async function recordAnswerEvent(answerId: string, event: Record<string, unknown>) {
  const response = await draftFetch(null, path(answerId, "/events"), {
    method: "POST",
    json: event,
  });
  if (!response.ok) throw new Error(await errorOf(response, "Could not record that."));
  return ((await response.json()) as { message?: string }).message;
}

/** The team's replies on the answers this member sent them, in one chat. */
export async function loadReplies(threadId: string, signal?: AbortSignal) {
  const response = await fetch(
    `/api/assistant/threads/${encodeURIComponent(threadId)}/replies`,
    signal ? { signal } : {},
  );
  if (!response.ok) return {};
  return ((await response.json()) as { replies?: Record<string, string> }).replies ?? {};
}

/**
 * How Production's answer cards explain themselves: thumbs recorded on the
 * turn record, and the host's `openTrace` (the Explain panel) and `report`;
 * without a host `report`, a report is recorded as a flag and the card says
 * it was noted.
 */
export function cloudReadings(
  host: {
    readonly report?: (answerId: string, part?: ReadingPart) => void;
    readonly openTrace?: (answerId: string) => void;
    readonly closeTrace?: () => void;
    readonly activeTrace?: string | null;
    /** The team's reply on each answer the member sent them. */
    readonly replies?: Readonly<Record<string, string>>;
  } = {},
): AnswerReadings {
  return {
    rate: (answerId, rating) => recordAnswerEvent(answerId, { kind: "feedback", rating }),
    report:
      host.report ??
      ((answerId, part) =>
        void recordAnswerEvent(answerId, {
          kind: "flag",
          ...(part ? { part: part.id } : {}),
        }).catch(() => undefined)),
    ...(host.openTrace ? { openTrace: host.openTrace } : {}),
    ...(host.closeTrace ? { closeTrace: host.closeTrace } : {}),
    ...(host.activeTrace ? { activeTrace: host.activeTrace } : {}),
    ...(host.replies ? { replyOf: (answerId: string) => host.replies?.[answerId] } : {}),
  };
}
