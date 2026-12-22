import { withoutScores } from "@/lib/chat-record/scores";
import { json } from "@/lib/semantic-draft/request";
import {
  answerIdSchema,
  authorizeRecordRequest,
  scopeToRecord,
  notFound,
} from "@/lib/chat-record/access";
import { readRecordByAnswer } from "@/lib/chat-record/store";
import { readingOf } from "@/lib/chat-record/reading";
import { correctionOf } from "@/lib/chat-record/feedback";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ answerId: string }> };

/**
 * The record of the turn that made an answer card, found by the
 * card's answer id (`run_query`'s tool_use id), for the chat's own member,
 * with the reading the Explain panel shows (match scores for Editors only).
 */
export async function GET(request: Request, { params }: Params) {
  const authorized = await authorizeRecordRequest(request, false);
  if (authorized.response) return authorized.response;
  const answerId = answerIdSchema.safeParse((await params).answerId);
  if (!answerId.success) return notFound();
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId: answerId.data });
  if (auth.response) return auth.response;
  const record = await readRecordByAnswer(auth.reader, answerId.data);
  if (!record) return notFound();
  // Where the answer's correction stands, for the card's status line.
  const correction = await correctionOf(auth.reader.projectId, answerId.data).catch(() => null);
  const read = readingOf(record, answerId.data, { scores: auth.editor });
  const reading = read && correction ? { ...read, correction } : read;
  return json({
    record: auth.editor ? record : withoutScores(record),
    editor: auth.editor,
    reading,
  });
}
