"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DraftReview } from "@/lib/deployments/draft-review";
import type { DashboardBreakage } from "@/lib/deployments/impact/dashboard-impact";
import type { UnscopedDataset } from "@/lib/customer-access/unscoped-datasets";
import { UnscopedDatasetsLine } from "./unscoped-datasets-warning";
import type { PassingPreview } from "./publish-passing";

/** What publishing does, by what it replaces. Nothing is live on a first publication. */
function publishCopy(review: DraftReview) {
  if (review.replacesCloudModel)
    return {
      title: "Switch to your code?",
      description:
        "Your code replaces the model built here. From then on it's managed in your repository and can't be edited in hypequery. Rolling back makes it editable here again.",
    };
  if (review.expectedRevision)
    return {
      title: "Publish these changes?",
      description: "They replace the live model straight away. You can roll back from Deployments.",
    };
  return {
    title: "Publish your model?",
    description: "Your API goes live with this model. You can roll back from Deployments.",
  };
}

export function PublishDialog({
  open,
  review,
  breakage,
  pending,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  review: DraftReview;
  /** The dashboards this publish breaks, said again here. */
  breakage: DashboardBreakage | null;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { title, description } = publishCopy(review);
  return (
    <ConfirmDialog
      open={open}
      title={title}
      description={
        <>
          {description}
          {breakage && breakage.tileCount > 0 ? (
            <span className="mt-2 block font-medium text-destructive">
              This breaks {breakage.tileCount} dashboard{" "}
              {breakage.tileCount === 1 ? "tile" : "tiles"}: see &ldquo;Dashboards this
              breaks&rdquo; in the review.
            </span>
          ) : null}
          <UnscopedDatasetsLine items={review.unscopedDatasets} />
        </>
      }
      confirmLabel="Publish"
      pendingLabel="Publishing…"
      pending={pending}
      confirmDisabled={!review.canPublish}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/** Some measures are held: publishes the ready ones; the held stay in the draft. */
export function PublishReadyDialog({
  preview,
  unscoped,
  pending,
  onConfirm,
  onCancel,
}: {
  preview: PassingPreview | null;
  /** The datasets any API key could read in full, said again here. */
  unscoped: readonly UnscopedDataset[] | undefined;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ready = preview?.selection.ready.length ?? 0;
  return (
    <ConfirmDialog
      open={preview !== null}
      title="Publish what's ready?"
      description={
        preview ? (
          <>
            {`${ready} measure${ready === 1 ? " goes" : "s go"} live. The ${preview.selection.held.length} still held stay in this draft for you to fix.`}
            <UnscopedDatasetsLine items={unscoped} />
          </>
        ) : null
      }
      confirmLabel={`Publish ${ready} measure${ready === 1 ? "" : "s"}`}
      pendingLabel="Publishing…"
      pending={pending}
      confirmDisabled={!preview?.canPublish}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      {preview?.selection.blockingReasons.map((reason) => (
        <p key={reason} role="alert" className="text-base text-destructive">
          {reason}
        </p>
      ))}
    </ConfirmDialog>
  );
}
