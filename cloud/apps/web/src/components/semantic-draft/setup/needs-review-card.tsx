"use client";

import { RiErrorWarningLine as Warning } from "@remixicon/react";
import type { MeasureReview } from "@/components/semantic-draft/checks/measure-review-queue";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/text/format";

/** Verified measures worth a look before the first publish, one at a time or all at once. */
export function NeedsReviewCard({
  model,
  review,
}: {
  model: DraftWorkingCopy;
  review: MeasureReview;
}) {
  return (
    <section
      aria-label="Needs review"
      className="space-y-4 rounded-xl border border-draft/40 bg-card p-4 text-base"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="flex items-center gap-2 font-medium">
            <Warning aria-hidden className="size-4 shrink-0 text-draft" />
            {plural(review.count, "measure")} to double-check
          </p>
          <p className="pl-6 text-muted-foreground">
            Check what each one computes. Looks right confirms it; anything else goes to the
            assistant.
          </p>
        </div>
        {/* One click for the lot; measures a check found wrong stay to change. */}
        {review.confirmable > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={review.confirming}
            disabled={model.busy || model.readOnly}
            onClick={() => void review.confirmAll()}
          >
            {review.confirmable === review.count
              ? "Looks right for all"
              : `Looks right for ${review.confirmable}`}
          </Button>
        ) : null}
      </div>
      {/* Review & publish is the banner pinned above the chat, not repeated here. */}
      {review.panel}
    </section>
  );
}
