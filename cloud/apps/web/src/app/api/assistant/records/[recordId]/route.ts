import { withoutScores } from "@/lib/chat-record/scores";
import { json } from "@/lib/semantic-draft/request";
import {
  authorizeRecordRequest,
  scopeToRecord,
  notFound,
  recordIdSchema,
} from "@/lib/chat-record/access";
import { readRecord } from "@/lib/chat-record/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ recordId: string }> };

/**
 * One turn record, for the member whose chat it is. Records are as
 * private as threads: another member, an Editor included, gets a 404. A turn
 * with no answer card (a refusal, "we don't have that") has no reading.
 */
export async function GET(request: Request, { params }: Params) {
  const authorized = await authorizeRecordRequest(request, false);
  if (authorized.response) return authorized.response;
  const id = recordIdSchema.safeParse((await params).recordId);
  if (!id.success) return notFound();
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { recordId: id.data });
  if (auth.response) return auth.response;
  const record = await readRecord(auth.reader, id.data);
  if (!record) return notFound();
  return json({
    record: auth.editor ? record : withoutScores(record),
    editor: auth.editor,
    reading: null,
  });
}
