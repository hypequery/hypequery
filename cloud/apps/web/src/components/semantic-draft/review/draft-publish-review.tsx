"use client";
import type { DashboardBreakage } from "@/lib/deployments/impact/dashboard-impact";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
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
import { publishPassing, readPassing, type PassingPreview } from "./publish-passing";
import { DraftReviewComparison } from "./draft-review-comparison";
import { CodeDraftChecks } from "@/components/deployments/code-draft-checks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { useServerSeeded } from "@/lib/client/use-server-seeded";
import { HeldMeasureGroups } from "../checks/held-measure-groups";
import { draftErrorMessage, errorOf } from "../../../lib/semantic-draft/client/fetch";

const reviewUrl = (draftId: string) => `/api/drafts/${encodeURIComponent(draftId)}/review`;

export function DraftPublishReview({
  draftId,
  initial,
}: {
  draftId: string;
  /** The review as the page loaded it; "Refresh review" and re-checks fetch it again. */
  initial?: { review: DraftReview } | { error: string };
}) {
  const router = useRouter();
  // The page's own review needs no fetch; every refresh does.
  const loaded = useServerSeeded<DraftReview>(
    draftId,
    initial ? ("review" in initial ? { value: initial.review } : initial) : undefined,
    async (signal) => {
      const response = await fetch(reviewUrl(draftId), { cache: "no-store", signal });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not load the publication review."));
      return ((await response.json()) as { review: DraftReview }).review;
    },
    (error) => draftErrorMessage(error, "Could not load the publication review."),
  );
  const { key, current, refresh } = loaded;
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const review = current?.value;
  const reviewKey = review
    ? `${key}:${review.releaseIdentity}:${review.expectedRevision}:${review.workingIdentity ?? ""}`
    : null;
  const canPublish = Boolean(review?.canPublish);
  // The dashboards this publish breaks, said again in the confirmation.
  const [breakage, setBreakage] = useState<DashboardBreakage | null>(null);
  /**
   * Publishing changes the shell too (its drafts, Production, and after the first its
   * navigation), and layouts don't re-render on navigation: the refresh queued
   * behind the push renders the destination's whole tree, shell included.
   */
  const leaveFor = (href: string) => {
    router.push(href);
    router.refresh();
  };
  // Some measures held: Publish offers the ready ones; the held stay in the draft.
  const [partial, setPartial] = useState<PassingPreview | null>(null);
  // The server's answer: some measures held, and the rest can go live on their own.
  const held = review?.source === "chat" && Boolean(review.readyOnly);
  const requestPartial = async () => {
    setBusy(true);
    try {
      setPartial(await readPassing(draftId));
    } catch (error) {
      toast.error("Couldn’t check what’s ready", {
        description: draftErrorMessage(error, "Could not check what's ready."),
      });
    } finally {
      setBusy(false);
    }
  };
  const confirmPartial = async () => {
    if (!partial) return;
    setBusy(true);
    try {
      await publishPassing(draftId, partial);
      leaveFor(`/chat?published=1&heldDraft=${encodeURIComponent(draftId)}`);
    } catch (error) {
      toast.error("Couldn’t publish", {
        description: draftErrorMessage(error, "Could not publish the ready measures."),
        duration: 10000,
      });
      setBusy(false);
    }
  };

  const requestPublish = async () => {
    if (held) return void requestPartial();
    if (!review || busy || (!review.canPrepare && !review.canPublish)) return;
    if (!review.canPrepare) {
      setConfirming(reviewKey);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/save`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedRevision: review.workingRevision,
          expectedDraftIdentity: review.workingIdentity,
        }),
      });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not validate the draft.", review.after));
      const saved = (await response.json()) as { releaseIdentity: string };
      const refreshed = await fetch(reviewUrl(draftId), { cache: "no-store" });
      if (!refreshed.ok)
        throw new Error(await errorOf(refreshed, "Could not refresh the publication review."));
      const { review: next } = (await refreshed.json()) as { review: DraftReview };
      if (
        !next?.canPublish ||
        next.releaseIdentity !== saved.releaseIdentity ||
        next.expectedRevision !== review.expectedRevision ||
        next.workingIdentity !== review.workingIdentity
      ) {
        throw new Error("The draft or production changed. Refresh the review before publishing.");
      }
      loaded.set(next);
      setConfirming(
        `${key}:${next.releaseIdentity}:${next.expectedRevision}:${next.workingIdentity ?? ""}`,
      );
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
    } catch (error) {
      setConfirming(null);
      toast.error("Couldn’t validate draft", {
        description: draftErrorMessage(error, "Could not validate the draft."),
        duration: 10000,
        action: { label: "Refresh review", onClick: refresh },
      });
    } finally {
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!review || !canPublish || busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          releaseIdentity: review.releaseIdentity,
          expectedRevision: review.expectedRevision,
          ...(review.source === "chat" ? { expectedWorkingRevision: review.workingRevision } : {}),
          // The dialog said so before the user confirmed.
          ...(review.replacesCloudModel ? { takeOwnership: true } : {}),
        }),
      });
      if (!response.ok) throw new Error(await errorOf(response, "Could not publish the draft."));
      const result = (await response.json()) as { draftArchived?: boolean };
      // Navigation is asynchronous; keep Publish locked until the page unmounts.
      // The first publication lands in the Production chat, which opens with "You're live".
      if (!review.expectedRevision) return leaveFor("/chat?published=1");
      // Where to go next is the page itself; the toast just confirms it.
      toast.success(result.draftArchived ? "Draft published. Draft archived." : "Draft published.");
      leaveFor("/datasets");
    } catch (error) {
      setConfirming(null);
      toast.error("Couldn’t publish draft", {
        description: draftErrorMessage(error, "Could not publish the draft."),
        duration: 10000,
        action: { label: "Refresh review", onClick: refresh },
      });
      setBusy(false);
    }
  };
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
              disabled={busy || (!review?.canPublish && !review?.canPrepare && !held)}
              loading={busy && !confirming}
              loadingText="Checking…"
              onClick={() => void requestPublish()}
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
              key={`impact:${reviewKey}`}
              review={review}
              onDashboardBreakage={setBreakage}
            />
          ) : null}
          <DraftReviewComparison key={reviewKey} review={review} />
          <ConfirmDialog
            open={confirming !== null && confirming === reviewKey}
            title={
              review.replacesCloudModel
                ? "Switch to your code?"
                : review.expectedRevision
                  ? "Publish these changes?"
                  : "Publish your model?"
            }
            description={
              <>
                {/* Nothing is live on a first publication, so nothing is replaced. */}
                {review.replacesCloudModel
                  ? "Your code replaces the model built here. From then on it's managed in your repository and can't be edited in hypequery. Rolling back makes it editable here again."
                  : review.expectedRevision
                    ? "They replace the live model straight away. You can roll back from Deployments."
                    : "Your API goes live with this model. You can roll back from Deployments."}
                {breakage && breakage.tileCount > 0 ? (
                  <span className="mt-2 block font-medium text-destructive">
                    This breaks {breakage.tileCount} dashboard{" "}
                    {breakage.tileCount === 1 ? "tile" : "tiles"}: see &ldquo;Dashboards this
                    breaks&rdquo; in the review.
                  </span>
                ) : null}
              </>
            }
            confirmLabel="Publish"
            pendingLabel="Publishing…"
            pending={busy}
            confirmDisabled={!canPublish}
            onConfirm={() => void publish()}
            onCancel={() => setConfirming(null)}
          />
          <ConfirmDialog
            open={partial !== null}
            title="Publish what's ready?"
            description={
              partial
                ? `${partial.selection.ready.length} measure${partial.selection.ready.length === 1 ? " goes" : "s go"} live. The ${partial.selection.held.length} still held stay in this draft for you to fix.`
                : null
            }
            confirmLabel={`Publish ${partial?.selection.ready.length ?? ""} measures`}
            pendingLabel="Publishing…"
            pending={busy}
            confirmDisabled={!partial?.canPublish}
            onConfirm={() => void confirmPartial()}
            onCancel={() => setPartial(null)}
          >
            {partial?.selection.blockingReasons.map((reason) => (
              <p key={reason} role="alert" className="text-base text-destructive">
                {reason}
              </p>
            ))}
          </ConfirmDialog>
        </>
      ) : null}
    </DraftReviewPage>
  );
}
