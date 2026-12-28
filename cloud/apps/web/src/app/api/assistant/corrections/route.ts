import { z } from "zod";

import {
  answerIdSchema,
  authorizeRecordRequest,
  scopeToRecord,
  notFound,
} from "@/lib/chat-record/access";
import { sendCorrectionToTeam } from "@/lib/chat-record/feedback-flow";
import { fixSchema } from "@/lib/chat-record/fix";
import { projectRecord } from "@/lib/chat-record/projection";
import { appendOutcomeEvent, readRecordByAnswer } from "@/lib/chat-record/store";
import { readJson } from "@/lib/http/bounded-body";
import { redactedText } from "@/lib/privacy/redact-secrets";
import { json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z
  .object({
    answerId: answerIdSchema,
    partId: z.string().max(200).optional(),
    note: z.string().trim().max(1_000).transform(redactedText).optional(),
    fix: fixSchema.optional(),
  })
  .strict();

/**
 * "Send to the team": an Analyst's correction, sent to the
 * Developers' and Admins' Inbox as answer feedback carrying a projected copy
 * of the flagged answer's trace: that copy is
 * all another member sees.
 */
export async function POST(request: Request) {
  const authorized = await authorizeRecordRequest(request, true);
  if (authorized.response) return authorized.response;
  const body = bodySchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send the answer and what is wrong." }, 400);
  const { answerId, partId, note, fix } = body.data;
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId });
  if (auth.response) return auth.response;
  const record = await readRecordByAnswer(auth.reader, answerId);
  if (!record) return notFound();
  const projected = projectRecord(record, answerId, { scores: false });
  const sent = await sendCorrectionToTeam({
    projectId: auth.reader.projectId,
    userId: auth.reader.userId,
    record,
    answerId,
    partId,
    note,
    trace: { ...projected, ...(partId ? { partId } : {}), ...(fix ? { fix } : {}) },
  });
  await appendOutcomeEvent(auth.reader, record.id, {
    kind: "flag",
    answerId,
    actorId: auth.reader.userId,
    body: { sentToTeam: sent.id, ...(partId ? { part: partId } : {}) },
  }).catch(() => null);
  return json({
    feedbackId: sent.id,
    number: sent.number,
    message: "Sent to your team, with the trace attached.",
  });
}
