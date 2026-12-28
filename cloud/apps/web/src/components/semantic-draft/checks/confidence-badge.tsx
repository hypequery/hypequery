import {
  CONFIDENCE_LABEL,
  type ConfidenceLevel,
} from "@/lib/semantic-draft/checks/measure-confidence";
import { cn } from "@/lib/utils";

const TONE: Record<ConfidenceLevel, string> = {
  high: "bg-success/10 text-emerald-800 dark:text-emerald-300",
  "review-suggested": "bg-amber-500/10 text-amber-800 dark:text-amber-300",
  "needs-review": "bg-destructive/10 text-destructive",
};

/** A measure's confidence level (C2), as review and setup show it. */
export function ConfidenceBadge({ level }: { level: ConfidenceLevel }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium",
        TONE[level],
      )}
    >
      {CONFIDENCE_LABEL[level]}
    </span>
  );
}
