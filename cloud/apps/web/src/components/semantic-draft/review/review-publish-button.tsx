import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

export const NO_CHANGES_TO_REVIEW = "No changes to review. This draft matches Production.";

/** False once a draft matches what is live; a first version always has something to review. */
export function hasChangesToReview(
  state: Pick<DraftState, "draft" | "liveContract" | "documentsChanged">,
) {
  if (!state.liveContract || state.documentsChanged) return true;
  return diffContracts(state.liveContract, state.draft).changes.length > 0;
}

/**
 * The header's Review & publish: a link when there is something to review,
 * otherwise disabled, with the reason as a tooltip when there is one to give.
 */
export function ReviewPublishButton({
  href,
  reason,
  className = "",
}: {
  href?: string | undefined;
  reason?: string | undefined;
  className?: string;
}) {
  const label = (
    <>
      <span className="sm:hidden">Review</span>
      <span className="hidden sm:inline">Review & publish</span>
    </>
  );
  if (href)
    return (
      <Button asChild size="sm" variant="ghost" className={`px-2 sm:px-3 ${className}`}>
        <Link href={href}>{label}</Link>
      </Button>
    );
  const button = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled
      className={`px-2 sm:px-3 ${className}`}
    >
      {label}
    </Button>
  );
  if (!reason) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button takes no pointer events, so the span carries the tooltip. */}
        <span tabIndex={0} className={`inline-flex ${className}`}>
          {button}
          <span className="sr-only">{reason}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}
