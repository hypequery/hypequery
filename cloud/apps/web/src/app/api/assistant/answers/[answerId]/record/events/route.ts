import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import { json } from "@/lib/semantic-draft/request";
import {
  answerIdSchema,
  authorizeRecordRequest,
  scopeToRecord,
  notFound,
} from "@/lib/chat-record/access";
import { appendOutcomeEvent, readRecordByAnswer } from "@/lib/chat-record/store";
import { redactedText } from "@/lib/privacy/redact-secrets";
import { recordAnswerFeedback } from "@/lib/chat-record/feedback-flow";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ answerId: string }> };

const part = z.string().max(200);

/** What a member does with an answer after the turn, as the card reports it. */
const eventSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("chip.switch"),
      part,
      to: z.string().max(200),
      label: z.string().max(200).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("feedback"), rating: z.enum(["up", "down"]) }).strict(),
  z
    .object({
      kind: z.literal("flag"),
      part: part.optional(),
      note: z.string().trim().max(2_000).transform(redactedText).optional(),
    })
    .strict(),
]);

/**
 * Appends an outcome event to the answer's record, for the chat's own
 * member: a switched reading, a thumb, a flag. An Editor's thumbs-up confirms
 * the reading (the resolver turns it into a matcher).
 */
export async function POST(request: Request, { params }: Params) {
  const authorized = await authorizeRecordRequest(request, true);
  if (authorized.response) return authorized.response;
  const answerId = answerIdSchema.safeParse((await params).answerId);
  if (!answerId.success) return notFound();
  const body = eventSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send a switch, a rating or a flag." }, 400);
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId: answerId.data });
  if (auth.response) return auth.response;
  const record = await readRecordByAnswer(auth.reader, answerId.data);
  if (!record) return notFound();
  const { kind, ...rest } = body.data;
  const confirmed = kind === "feedback" && body.data.rating === "up" && auth.editor;
  const seq = await appendOutcomeEvent(auth.reader, record.id, {
    kind,
    answerId: answerId.data,
    actorId: auth.reader.userId,
    body: { ...rest, ...(confirmed ? { confirmed: true } : {}) },
  });
  if (seq === null) return notFound();
  if (kind === "chip.switch") return json({ recorded: true });
  // Thumbs and flags are also numbered feedback; an Editor's thumbs-up verifies the reading.
  const feedback = await recordAnswerFeedback({
    projectId: auth.reader.projectId,
    userId: auth.reader.userId,
    editor: auth.editor,
    record,
    answerId: answerId.data,
    kind: kind === "flag" ? "flag" : body.data.rating === "up" ? "thumbs-up" : "thumbs-down",
    ...(kind === "flag" && body.data.part ? { nodeId: body.data.part } : {}),
    ...(kind === "flag" && body.data.note ? { text: body.data.note } : {}),
  }).catch((error: unknown) => {
    console.error("Answer feedback was not recorded.", { name: (error as Error)?.name });
    return null;
  });
  return json({
    recorded: true,
    message: feedback?.verified
      ? "Verified: questions like this now take this reading. Remove it from Explain."
      : confirmed
        ? "Thanks, marked as confirmed."
        : "Thanks, noted.",
  });
}
