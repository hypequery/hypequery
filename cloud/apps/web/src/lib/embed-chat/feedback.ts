import { z } from "zod";
import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import type { StoredTurnRecord } from "@/lib/chat-record/model";

/**
 * "Report a problem" from a customer's end user: a numbered flag in
 * the project's Editors' Inbox, beside members' reports (decided 2026-11-24:
 * straight to the Inbox, tagged with the tenant). Like a member's report it
 * is sent on purpose, with their words, after the send step said the team
 * behind the product sees the question and the answer (0014): so it is
 * stored `shared`, with origin `feedback`. A report without words is refused,
 * since it wouldn't be an Inbox item. The Inbox names the sender "A customer"
 * and can't open the answer, which is scoped to that customer.
 *
 * The flag names only an answer the same end user was given: its turn record
 * must carry the project, tenant and usage pseudonym of their verified token,
 * so nothing in the request picks the tenant or reaches another user's
 * answer. The end user's subject is never stored, only the pseudonym the
 * usage ledger already keeps, and their words are redacted of anything that
 * looks like a credential before they're stored.
 */

export const END_USER_FEEDBACK_MAX_TEXT = 1000;

export const endUserFeedbackSchema = z
  .object({
    answerId: z.string().min(1).max(128),
    // Stored in Postgres text, which refuses NUL.
    text: z
      .string()
      .trim()
      .min(1)
      .max(END_USER_FEEDBACK_MAX_TEXT)
      .refine((text) => !text.includes("\u0000")),
  })
  .strict();

/** Per end user: a handful an hour, so one person can't flood the Editors' list. */
export const END_USER_FEEDBACK_RATE = { perHour: 10 } as const;
const EMISSION_MS = (60 * 60 * 1000) / END_USER_FEEDBACK_RATE.perHour;
const TOLERANCE_MS = EMISSION_MS * (END_USER_FEEDBACK_RATE.perHour - 1);

export type EndUserReporter = {
  readonly projectId: string;
  readonly tenantId: string;
  /** `usageSubjectHash(project, tenant, subject)`: never the subject itself. */
  readonly subjectHash: string;
};

export interface EndUserFeedbackDependencies {
  readonly readRecord?: (
    reader: EndUserReporter,
    answerId: string,
  ) => Promise<StoredTurnRecord | null>;
  readonly create?: (input: {
    readonly projectId: string;
    readonly recordId: string;
    readonly answerId: string;
    readonly tenantId: string;
    readonly kind: "flag";
    readonly origin: "feedback";
    readonly shared: true;
    readonly text: string;
    readonly summary: Record<string, unknown>;
  }) => Promise<{ readonly number: number }>;
  readonly limiter?: GatewayLimiterStore;
  readonly now?: () => Date;
}

export type EndUserFeedbackResult =
  | { readonly ok: true; readonly number: number }
  | { readonly ok: false; readonly reason: "not-found" }
  | { readonly ok: false; readonly reason: "rate-limited"; readonly retryAfterSeconds: number };

export async function fileEndUserFeedback(
  reporter: EndUserReporter,
  body: z.infer<typeof endUserFeedbackSchema>,
  dependencies: EndUserFeedbackDependencies = {},
): Promise<EndUserFeedbackResult> {
  const readRecord =
    dependencies.readRecord ?? (await import("@/lib/chat-record/store")).readEndUserRecordByAnswer;
  const record = await readRecord(reporter, body.answerId);
  if (!record) return { ok: false, reason: "not-found" };

  const limiter =
    dependencies.limiter ??
    (await import("@/lib/limits/limiter-store")).postgresGatewayLimiterStore;
  const admitted = await limiter.consumeRate({
    key: `answer-feedback:end-user:${reporter.projectId}:${reporter.subjectHash}`,
    emissionMs: EMISSION_MS,
    toleranceMs: TOLERANCE_MS,
    now: (dependencies.now ?? (() => new Date()))(),
  });
  if (!admitted.allowed)
    return {
      ok: false,
      reason: "rate-limited",
      retryAfterSeconds: Math.max(1, Math.ceil(admitted.retryAfterMs / 1000)),
    };

  const [{ redactedText }, { feedbackSummary }] = await Promise.all([
    import("@/lib/privacy/redact-secrets"),
    import("@/lib/chat-record/feedback-flow"),
  ]);
  const create =
    dependencies.create ??
    (async (input) =>
      (await import("@/lib/chat-record/feedback")).createFeedback({
        ...input,
        authorUserId: null,
      }));
  const created = await create({
    projectId: reporter.projectId,
    recordId: record.id,
    answerId: body.answerId,
    tenantId: reporter.tenantId,
    // A flag in their words, sent on purpose: an Inbox item (`shared_at` set).
    kind: "flag",
    origin: "feedback",
    shared: true,
    text: redactedText(body.text),
    summary: { ...feedbackSummary(record, body.answerId), reporter: "end-user" },
  });
  return { ok: true, number: created.number };
}
