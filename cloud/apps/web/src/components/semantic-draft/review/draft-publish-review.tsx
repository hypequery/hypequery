"use client";
import type { DashboardBreakage } from "@/lib/deployments/impact/dashboard-impact";
import { useState } from "react";
import Link from "next/link";
import { Callout } from "@/components/ui/callout";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { cn } from "@/lib/utils";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import { DraftReviewPage } from "./draft-review-page";
import { DraftReviewSkeleton } from "./draft-review-skeleton";
import { DraftConsumerImpact } from "./draft-consumer-impact";
import { FirstDeploymentProgress } from "../first-deployment-progress";
import { DraftReviewComparison } from "./draft-review-comparison";
import { CodeDraftChecks } from "@/components/deployments/code-draft-checks";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { useServerSeeded } from "@/lib/client/use-server-seeded";
import { HeldMeasureGroups } from "../checks/held-measure-groups";
import { errorMessage } from "@/lib/client/error-message";
import { PublishDialog, PublishReadyDialog } from "./publish-dialogs";
import { UnscopedDatasetsWarning } from "./unscoped-datasets-warning";
import { readReview, useDraftPublication } from "./use-draft-publication";

const LOAD_FAILED = "Could not load the publication review.";

export function DraftPublishReview({
  draftId,
  initial,
}: {
  draftId: string;
  /** The review as the page loaded it; "Refresh review" and re-checks fetch it again. */
  initial?: { review: DraftReview } | { error: string };
}) {
  // The page's own review needs no fetch; every refresh does.
  const { key, current, refresh, set } = useServerSeeded<DraftReview>(
    draftId,
    initial ? ("review" in initial ? { value: initial.review } : initial) : undefined,
    (signal) => readReview(draftId, LOAD_FAILED, signal),
    (failure) => errorMessage(failure, LOAD_FAILED),
  );
  const review = current?.value;
  const publication = useDraftPublication({
    draftId,
    loadKey: key,
    review,
    setReview: set,
    refresh,
  });
  // The dashboards this publish breaks, said again in the confirmation.
  const [breakage, setBreakage] = useState<DashboardBreakage | null>(null);
  return (
    <DraftReviewPage
      draftId={draftId}
      // Still onboarding until the first publish: the same strip as the chat, on its last step.
      above={
        review && !review.expectedRevision && review.source === "chat" ? (
          <FirstDeploymentProgress hasDatasets step={3} />
        ) : null
      }
    >
      <WorkspaceHeaderContent
        context={null}
        actions={
          <div className="flex flex-wrap gap-2">
            {review?.archived ? (
              <Button asChild size="sm" variant="outline">
                <Link href="/deployments/drafts">View drafts</Link>
              </Button>
            ) : null}
            {review?.stale && !review.archived ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/datasets/update?draft=${encodeURIComponent(draftId)}`}>
                  Update draft
                </Link>
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              disabled={publication.busy || !publication.canRequest}
              loading={publication.busy && !publication.confirming}
              loadingText="Checking…"
              onClick={() => void publication.requestPublish()}
            >
              Publish
            </Button>
          </div>
        }
      />
      {!current ? <DraftReviewSkeleton /> : null}
      {current?.error ? (
        <ErrorNotice
          message={current.error}
          onRetry={refresh}
          className={cn("py-3", DATASET_PAGE_PADDING_X)}
        />
      ) : null}
      {review ? (
        <>
          {review.blockedReason ? (
            <Callout role="alert" variant={review.stale ? "warning" : "info"} className="mx-4 mb-2">
              {review.blockedReason}
              {/* Which measures, and why: the count alone leaves nothing to act on. */}
              {review.heldMeasures.length ? (
                <details className="mt-2 text-base">
                  <summary className="cursor-pointer font-medium">
                    Show the held measures and why
                  </summary>
                  <HeldMeasureGroups measures={review.heldMeasures} className="mt-2" />
                  <p className="mt-2 text-muted-foreground">
                    Confirm or fix them in the draft, then come back to publish.
                  </p>
                </details>
              ) : null}
            </Callout>
          ) : null}
          <UnscopedDatasetsWarning review={review} />
          {review.source === "code" && review.releaseIdentity && !review.archived ? (
            <CodeDraftChecks
              draftId={draftId}
              releaseIdentity={review.releaseIdentity}
              report={review.codeChecks}
              pending={review.codeChecksPending}
              onChecked={refresh}
            />
          ) : null}
          {/* A first publication has no history to compare: nothing to show. */}
          {/* Its own key: a sibling can't share the comparison's. */}
          {review.expectedRevision ? (
            <DraftConsumerImpact
              key={`impact:${publication.reviewKey}`}
              review={review}
              onDashboardBreakage={setBreakage}
            />
          ) : null}
          <DraftReviewComparison key={publication.reviewKey} review={review} />
          <PublishDialog
            open={publication.confirming}
            review={review}
            breakage={breakage}
            pending={publication.busy}
            onConfirm={() => void publication.publish()}
            onCancel={publication.cancel}
          />
          <PublishReadyDialog
            preview={publication.partial}
            unscoped={review.unscopedDatasets}
            pending={publication.busy}
            onConfirm={() => void publication.publishReady()}
            onCancel={publication.cancelPartial}
          />
        </>
      ) : null}
    </DraftReviewPage>
  );
}
