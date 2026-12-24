"use client";

import { useMemo, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { draftReviewHrefFrom } from "@/components/app/workspace-selection";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import { failingGates } from "../checks/failing-checks";
import { StagingStatusLabel } from "../checks/staging-status";
import type { StagingStatus } from "../checks/use-auto-staging";
import {
  hasChangesToReview,
  NO_CHANGES_TO_REVIEW,
  ReviewPublishButton,
} from "../review/review-publish-button";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

/** The header's save and staging status, and Review & publish, portalled into the shell. */
export function DraftChatHeader({
  model,
  staging,
  viewActions,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  viewActions?: ReactNode;
}) {
  const state = model.state;
  const pathname = usePathname();
  const changed = useMemo(() => (state ? hasChangesToReview(state) : true), [state]);
  return (
    <WorkspaceHeaderContent
      context={null}
      actions={
        state && !model.readOnly && state.onboardingDeployment !== "code" ? (
          <span className="flex items-center gap-3">
            <span role="status" aria-live="polite" className="flex items-center gap-2 text-base">
              <StagingStatusLabel
                status={staging}
                failing={failingGates(model)}
                contract={state.draft}
              />
            </span>
            <ReviewPublishButton
              href={
                state.draft.datasets.length && changed
                  ? draftReviewHrefFrom(pathname, state.deploymentDraftId)
                  : undefined
              }
              reason={
                state.draft.datasets.length
                  ? NO_CHANGES_TO_REVIEW
                  : "Add a dataset before reviewing and publishing"
              }
            />
            {viewActions}
          </span>
        ) : (
          viewActions
        )
      }
    />
  );
}
