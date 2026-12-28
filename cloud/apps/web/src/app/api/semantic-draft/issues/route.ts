import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import {
  applyIssueAnswers,
  issueAnswerSchema,
  issueAnswersRequest,
} from "@/lib/semantic-draft/issues/issues";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveOnboardingAnswers } from "@/lib/semantic-draft/draft/store";
import { gateProtocol } from "@/lib/semantic-draft/checks/gates";
export const dynamic = "force-dynamic";
const batchSchema = z
  .object({
    revision: z.number().int().positive(),
    answers: z.array(issueAnswerSchema).min(1).max(50),
  })
  .strict();
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before answering issues." }, 400);
  const parsed = batchSchema.safeParse(await readJson(request));
  if (!parsed.success)
    return json(
      { error: "Choose a valid answer for each issue.", issues: parsed.error.issues },
      400,
    );
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.revision !== parsed.data.revision || draft.archived)
      return json({ error: "This draft changed. Reload before submitting answers." }, 409);
    let result;
    try {
      result = applyIssueAnswers({
        schema: draft.schema,
        contract: draft.contract,
        resolutions: draft.onboardingResolutions,
        answers: parsed.data.answers,
        userId: auth.userId,
      });
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "The findings changed. Reload first." },
        409,
      );
    }
    const protocol = gateProtocol(result.contract);
    if (!protocol.ok)
      return json({ error: "These answers would leave an invalid model.", gates: [protocol] }, 422);
    await saveOnboardingAnswers(
      auth.target.project.id,
      auth.draftId,
      draft.revision,
      auth.userId,
      result.contract,
      result.resolutions,
    );
    return json({
      revision: draft.revision + 1,
      request: issueAnswersRequest(result.resolutions.slice(-parsed.data.answers.length)),
    });
  } catch (error) {
    return draftErrorResponse(error, "save onboarding answers");
  }
}
