import { redirect } from "next/navigation";
import { LimitedDataNotice } from "@/components/app/limited-data-notice";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { SemanticDraftWorkspace } from "@/components/semantic-draft/semantic-draft-workspace";
import { ErrorNotice } from "@/components/ui/error-notice";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { getWorkspaceDraft } from "@/lib/datasets/overview";
import { readOnboardingPreference } from "@/lib/onboarding/preference-store";
import { loadDraftState } from "@/lib/semantic-draft/draft-view";
import { cn } from "@/lib/utils";
import type { ChatPageInput } from "./chat-page-input";

/** Chat in the draft the address names, where a change to the model is made. */
export async function draftChat({
  target,
  role,
  userId,
  organizationSlug,
  draftId,
}: ChatPageInput & { readonly organizationSlug: string; readonly draftId: string }) {
  if (!(await seesEveryDataset(target.project.id, userId))) return <LimitedDataNotice />;
  // First-time setup needs a saved connection, whichever draft link brought the user here.
  if (!target.project.currentRevision && !(await hasClickHouseConnection(target.project.id)))
    redirect("/onboarding/clickhouse");
  const draft = await getWorkspaceDraft(target.project.id, target.target, draftId);
  if (!draft)
    return (
      <ErrorNotice
        message="Draft not found in this project. Select Production or another draft."
        className={cn("py-4", DATASET_PAGE_PADDING_X)}
      />
    );
  if (draft.source === "code") redirect(`/datasets?draft=${encodeURIComponent(draft.id)}`);
  // Loaded here, so the route's loading.tsx is the draft chat's only loading state.
  const initialState = await loadDraftState(
    target,
    { userId, organizationSlug, role },
    draft.id,
    readOnboardingPreference,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SemanticDraftWorkspace
        key={draft.id}
        firstDeployment={!target.project.currentRevision}
        initialDraftId={draft.id}
        initialState={initialState}
        shellSelection
      />
    </div>
  );
}
