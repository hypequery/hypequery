import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { z } from "zod";

import { FixStagingError, undoFixInDraft } from "@/lib/assistant/fixes";
import {
  authorizeRecordRequest,
  scopeToRecord,
  answerIdSchema,
  notFound,
} from "@/lib/chat-record/access";
import { untrackFixInDraft } from "@/lib/chat-record/feedback-flow";
import { appendOutcomeEvent, readRecordByAnswer } from "@/lib/chat-record/store";
import { readJson } from "@/lib/http/bounded-body";
import { can } from "@/lib/organizations/capabilities";
import { draftErrorResponse, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const undoSchema = z
  .object({
    answerId: answerIdSchema,
    draftId: z.string().uuid(),
    /** The draft's revision right after the correction: Undo refuses once anything came after. */
    revision: z.number().int().min(0),
  })
  .strict();

/**
 * Undo, from the toast that confirmed a correction: the draft goes back to
 * how it was, the answer's correction is open again and the explanation stops
 * showing it in the draft. Editors only, like saving it.
 */
export async function POST(request: Request) {
  const authorized = await authorizeRecordRequest(request, true);
  if (authorized.response) return authorized.response;
  if (!can(authorized.auth.context.membership.role, "deployment:publish"))
    return json({ error: "Your role can't change the data model." }, 403);
  const body = undoSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send the answer, the draft and its revision." }, 400);
  const { answerId, draftId, revision } = body.data;
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId });
  if (auth.response) return auth.response;
  // The fix goes into a draft, which holds the whole model.
  if (!(await seesEveryDataset(auth.reader.projectId, auth.reader.userId)))
    return json({ error: NEEDS_EVERY_DATASET }, 403);
  const record = await readRecordByAnswer(auth.reader, answerId);
  if (!record) return notFound();
  try {
    await undoFixInDraft({
      target: auth.auth.target,
      userId: auth.reader.userId,
      draftId,
      answerId,
      revision,
    });
  } catch (error) {
    if (error instanceof FixStagingError) return json({ error: error.message }, error.status);
    return draftErrorResponse(error, "undo the correction");
  }
  await appendOutcomeEvent(auth.reader, record.id, {
    kind: "fix.undone",
    answerId,
    actorId: auth.reader.userId,
    body: { draftId },
  }).catch(() => null);
  await untrackFixInDraft({
    projectId: auth.reader.projectId,
    userId: auth.reader.userId,
    answerId,
  }).catch((error: unknown) =>
    console.error("The correction's status was not reset.", { name: (error as Error)?.name }),
  );
  return json({ undone: true });
}
