import { NEEDS_EVERY_DATASET, seesEveryDataset } from "@/lib/dataset-access/member";
import { readJson } from "@/lib/http/bounded-body";
import { can } from "@/lib/organizations/capabilities";
import { FixStagingError, applyFixToDraft } from "@/lib/assistant/fixes";
import { authorizeRecordRequest, scopeToRecord, notFound } from "@/lib/chat-record/access";
import { CAUSES, type Cause } from "@/lib/chat-record/fix";
import { answerOf, fixRequestSchema } from "@/lib/chat-record/fix-request";
import { appendOutcomeEvent, readRecordByAnswer } from "@/lib/chat-record/store";
import { trackFixInDraft } from "@/lib/chat-record/feedback-flow";
import { draftErrorResponse, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const isCause = (value: string | undefined): value is Cause =>
  value !== undefined && (CAUSES as readonly string[]).includes(value);

/**
 * A correction from an answer's explanation or fix tray: saved
 * straight into the draft the member chose (a new one is created and named
 * first), the answer pinned on it in the draft's chat. Editors only
 * (`deployment:publish`); an Analyst sends a correction request to the team
 * instead. The response's `revision` is what Undo checks against.
 */
export async function POST(request: Request) {
  const authorized = await authorizeRecordRequest(request, true);
  if (authorized.response) return authorized.response;
  if (!can(authorized.auth.context.membership.role, "deployment:publish"))
    return json({ error: "Your role can't change the data model. Send it to your team." }, 403);
  const body = fixRequestSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send the answer, the fix and the draft." }, 400);
  const { answerId, fix, draftId, cause } = body.data;
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId });
  if (auth.response) return auth.response;
  // The fix goes into a draft, which holds the whole model.
  if (!(await seesEveryDataset(auth.reader.projectId, auth.reader.userId)))
    return json({ error: NEEDS_EVERY_DATASET }, 403);
  const record = await readRecordByAnswer(auth.reader, answerId);
  if (!record) return notFound();
  const answer = answerOf(
    record.events.find((event) => event.kind === "answer" && event.answerId === answerId)?.body,
  );
  try {
    const staged = await applyFixToDraft({
      target: auth.auth.target,
      userId: auth.reader.userId,
      draftId,
      fix,
      source: {
        answerId,
        recordId: record.id,
        ...(answer?.title ? { title: answer.title } : {}),
        ...(isCause(cause) ? { cause } : {}),
      },
    });
    await appendOutcomeEvent(auth.reader, record.id, {
      kind: "fix.staged",
      answerId,
      actorId: auth.reader.userId,
      body: { draftId: staged.draftId, draftName: staged.draftName, fix, applied: staged.applied },
    }).catch(() => null);
    // The correction is in a draft now, and the verified answer it settles waits for that
    // draft's release before the resolver reads it.
    await trackFixInDraft({
      projectId: auth.reader.projectId,
      userId: auth.reader.userId,
      record,
      answerId,
      partId: body.data.partId,
      fix,
      draftId: staged.draftId,
      draftName: staged.draftName,
    }).catch((error: unknown) =>
      console.error("The correction's status was not updated.", { name: (error as Error)?.name }),
    );
    return json({
      ...staged,
      // A model change has no structured form yet: the draft's assistant gets it as a request.
      ...(fix.target === "model" ? { request: fix.request } : {}),
    });
  } catch (error) {
    if (error instanceof FixStagingError) return json({ error: error.message }, error.status);
    return draftErrorResponse(error, "open the draft with the fix");
  }
}
