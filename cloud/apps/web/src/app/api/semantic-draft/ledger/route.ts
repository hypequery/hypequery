import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readDraftLedger, readPublishedLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import { numberFindings } from "@/lib/semantic-draft/evidence/number-findings";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  try {
    const projectId = auth.target.project.id;
    if (auth.draftId) {
      const draft = await readDraft(projectId, auth.draftId);
      if (!draft) return json({ error: "Draft not found for this project." }, 404);
      const resolutions = draft.onboardingResolutions ?? [];
      return json({
        entries: await readDraftLedger(projectId, auth.draftId),
        // What changes a number, with its suggested fix: read by the assistant.
        numberFindings: numberFindings(
          draft.schema,
          draft.contract,
          draft.businessProfile,
          onboardingIssues(draft.schema, draft.contract, resolutions),
        ),
      });
    }
    const live = await readActiveDeploymentContract(auth.target.target);
    return json({
      entries: live ? await readPublishedLedger(projectId, live.releaseIdentity) : [],
    });
  } catch (error) {
    return draftErrorResponse(error, "read onboarding evidence");
  }
}
