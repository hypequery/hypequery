"use client";
import type { ReactNode } from "react";
import { RiLoader4Line as Spinner } from "@remixicon/react";
import { useTellAssistant } from "@/components/assistant/tell-assistant";
import {
  useMeasureReview,
  type MeasureReview,
} from "@/components/semantic-draft/checks/measure-review-queue";
import type { StagingStatus } from "@/components/semantic-draft/checks/use-auto-staging";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { CheckAgainButton } from "./check-again-button";
import { modelSize } from "./model-size";
import { NeedsReviewCard } from "./needs-review-card";
import { UnverifiedMeasuresCard } from "./unverified-measures-card";
import { useAcceptMeasures } from "./use-accept-measures";

/** Where setup ends, with the measures to review in the same card. */
export function SetupEnd({
  model,
  staging,
  reviewable,
  afterReady,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  /** Nothing else is being asked, so measures can be reviewed. */
  reviewable: boolean;
  /** Shown under the ready card once nothing is left to review. */
  afterReady?: ReactNode;
}) {
  const review = useMeasureReview({
    model,
    disabled: model.busy || model.readOnly || staging.kind === "preparing",
    // Confirmations (from the buttons or the chat) don't move the revision.
    refresh: `${model.state!.revision}:${model.state!.schema.measureConfirmations?.length ?? 0}:${staging.kind}`,
    enabled: reviewable && (staging.kind === "ready" || staging.kind === "unverified"),
    // Once nothing is unverified, the review is the next step on its own.
    inline: staging.kind === "ready",
    // Inside the unverified card, only the measures it lists; the rest come after.
    only: staging.kind === "unverified" ? staging.measures : undefined,
  });
  return (
    <>
      <SetupReady model={model} staging={staging} review={review} />
      {staging.kind === "ready" && !review.count ? afterReady : null}
    </>
  );
}

/**
 * Where setup ends: ready to review and publish, or a warning (with its reason)
 * about measures the app couldn't verify, accepted in one step. Never an error.
 */
export function SetupReady({
  model,
  staging,
  review,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  review?: MeasureReview;
}) {
  // Kept here, not in the card: checks running again replace the card for a while.
  const acceptance = useAcceptMeasures(model);
  const tell = useTellAssistant({ subject: "the unverified measures", disabled: model.busy });
  if (staging.kind === "unverified")
    return (
      <UnverifiedMeasuresCard
        model={model}
        staging={staging}
        acceptance={acceptance}
        tell={tell}
        review={review}
      />
    );
  if (staging.kind === "ready" && review?.count)
    return <NeedsReviewCard model={model} review={review} />;
  // Ready with nothing to review: the banner pinned above the chat says so.
  if (staging.kind === "ready") return null;
  // The chat's own "Couldn't reach ClickHouse" card covers a failing connection check.
  if (
    staging.kind === "unreachable" &&
    model.checked?.gates.some((gate) => !gate.ok && gate.unreachable)
  )
    return null;
  if (staging.kind === "unreachable")
    return (
      <p
        role="status"
        className="flex flex-wrap items-center gap-2 text-base text-muted-foreground"
      >
        Couldn&apos;t run the checks against ClickHouse. Trying again shortly.
        <CheckAgainButton model={model} />
      </p>
    );
  // Only while checks actually run; the short pause before them shows nothing.
  if (staging.kind === "preparing")
    return (
      <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
        <Spinner aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        Checking {modelSize(model.state!.draft)} against ClickHouse before review…
      </p>
    );
  return null;
}
