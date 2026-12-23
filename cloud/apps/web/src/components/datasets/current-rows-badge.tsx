"use client";
import { useId } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  CURRENT_ROWS_LABEL,
  currentRowsExplanation,
  type ResolvedDataset,
} from "@/lib/datasets/current-rows";
import { cn } from "@/lib/utils";

const badgeClass =
  "inline-flex shrink-0 whitespace-nowrap rounded-md bg-bg-alt px-1.5 py-0.5 text-xs text-muted-foreground";

/**
 * "Latest version of each row" on a dataset's page when it reads resolved rows
 * (ClickHouse FINAL). The explanation shows on hover or keyboard focus and is
 * the badge's accessible description, so screen readers hear it too.
 */
export function CurrentRowsBadge({
  dataset,
  className,
}: {
  dataset: ResolvedDataset;
  className?: string;
}) {
  const id = useId();
  const explanation = currentRowsExplanation(dataset);
  if (!explanation) return null;
  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            data-slot="current-rows-badge"
            tabIndex={0}
            aria-describedby={id}
            className={cn(
              badgeClass,
              "outline-none focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}
          >
            {CURRENT_ROWS_LABEL}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-72 text-balance">{explanation}</TooltipContent>
      </Tooltip>
      <span id={id} className="sr-only">
        {explanation}
      </span>
    </TooltipProvider>
  );
}
