import { memberRunQuery } from "@/lib/analyses/member-query";
import { authorizeRecordRequest, scopeToRecord, notFound } from "@/lib/chat-record/access";
import { fixField, headline, queryWithFix } from "@/lib/chat-record/fix";
import { answerOf, fixPreviewSchema } from "@/lib/chat-record/fix-request";
import { appendOutcomeEvent, readRecordByAnswer } from "@/lib/chat-record/store";
import { advanceCorrection } from "@/lib/chat-record/feedback";
import { readJson } from "@/lib/http/bounded-body";
import { json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Previews a fix on the flagged answer: the answer's query as it ran,
 * and with the fix's field in place of the flagged one, both on Production as
 * the member, under chat's execution limits. A glossary or metadata fix only
 * changes how a word is read, never what a field computes, so the patched
 * reading runs on the live release; nothing is written to any draft.
 */
export async function POST(request: Request) {
  const authorized = await authorizeRecordRequest(request, true);
  if (authorized.response) return authorized.response;
  const body = fixPreviewSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Send the answer and the fix to preview." }, 400);
  const { answerId, partId, fix } = body.data;
  // The record's own project, whichever project this browser has selected.
  const auth = await scopeToRecord(authorized, { answerId });
  if (auth.response) return auth.response;
  const record = await readRecordByAnswer(auth.reader, answerId);
  if (!record) return notFound();
  const answer = answerOf(
    record.events.find((event) => event.kind === "answer" && event.answerId === answerId)?.body,
  );
  if (!answer) return notFound();
  const after = queryWithFix(answer.query, answer.dataset, partId, fix);
  if (!after) return json({ preview: null, reason: "This fix doesn't change the answer's query." });
  const run = memberRunQuery({
    request,
    member: { userId: auth.reader.userId },
    target: auth.auth.target.target,
  });
  const [before, fixed] = await Promise.all([
    run(answer.dataset, answer.query),
    run(answer.dataset, after),
  ]);
  if (!before.ok || !fixed.ok)
    return json(
      {
        error: `The preview could not run: ${(!before.ok ? before : fixed.ok ? null : fixed)?.message ?? "The query was refused."}`,
      },
      502,
    );
  const from = partId?.split(":")[1];
  const preview = {
    measure: fixField(fix)?.field ?? null,
    before: headline(before.rows, from),
    after: headline(fixed.rows, fixField(fix)?.field),
    rows: { before: before.rows.length, after: fixed.rows.length },
    query: after,
  };
  await appendOutcomeEvent(auth.reader, record.id, {
    kind: "fix.previewed",
    answerId,
    actorId: auth.reader.userId,
    body: { partId: partId ?? null, fix, before: preview.before, after: preview.after },
  }).catch(() => null);
  // The answer's correction has had its fix previewed.
  await advanceCorrection(auth.reader.projectId, answerId, { status: "previewed" }).catch(
    () => null,
  );
  return json({ preview });
}
