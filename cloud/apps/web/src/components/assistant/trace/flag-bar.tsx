"use client";

import { RiCloseLine as Close } from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import { SHARED_WITH_TEAM } from "@/components/assistant/inbox/shared-notice";
import { cn } from "@/lib/utils";

/** Quick reasons for a flagged step, by what kind of step it is (product plan, "Directing a fix"). */
const REASONS: Record<string, readonly string[]> = {
  measure: ["Wrong field", "Wrong definition", "Something else"],
  dimension: ["Wrong field", "Something else"],
  filter: ["Shouldn't be filtered", "Wrong time range", "Something else"],
  time: ["Wrong time range", "Something else"],
  answer: [
    "Wrong field",
    "Wrong definition",
    "Shouldn't be filtered",
    "Wrong time range",
    "Something else",
  ],
};

export const reasonsFor = (partId: string | undefined) =>
  REASONS[partId?.split(":")[0] ?? "answer"] ?? REASONS.answer!;

/** The composer chip's words for a flagged step: "Reading: gross_revenue", or the whole answer. */
export function flagLabel(partId: string | undefined) {
  if (!partId) return "Answer";
  const [kind, name] = partId.split(":");
  return kind === "filter" ? "Filter" : `Reading: ${name ?? kind}`;
}

/**
 * The step chip above the composer: "@Reading: revenue" and quick
 * reasons. The member's next message goes to the same thread with the flag,
 * and that turn diagnoses the step.
 */
export function FlagBar({
  label,
  partId,
  reason,
  onReason,
  onClear,
}: {
  /** What was flagged, e.g. "Reading: revenue", or the answer's title. */
  label: string;
  partId?: string | undefined;
  reason: string | null;
  onReason: (reason: string | null) => void;
  onClear: () => void;
}) {
  return (
    <div data-slot="flag-bar" className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <span
          data-slot="flag-chip"
          className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 font-mono text-sm text-accent"
        >
          @{label}
        </span>
        <span className="text-sm text-muted-foreground">
          Say what&apos;s wrong, or pick a reason.
        </span>
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Don't flag it"
          className="ml-auto size-7 [&_svg]:size-3.5"
          onClick={onClear}
        >
          <Close aria-hidden />
        </IconButton>
      </div>
      <div role="group" aria-label="Quick reasons" className="flex flex-wrap gap-1.5">
        {reasonsFor(partId).map((option) => (
          <Button
            key={option}
            type="button"
            variant="outline"
            size="sm"
            aria-pressed={reason === option}
            className={cn("h-7 rounded-full px-2.5", reason === option && "bg-accent-soft")}
            onClick={() => onReason(reason === option ? null : option)}
          >
            {option}
          </Button>
        ))}
      </div>
      {/* Sending it shares this one question and answer with the team's Inbox (decision 0014). */}
      <p className="text-xs text-muted-foreground">{SHARED_WITH_TEAM}</p>
    </div>
  );
}
