"use client";

import { RiCompass3Line as Compass } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import type { PublishedDataSummary } from "@/lib/assistant/published-starters";

export const WHAT_CAN_I_ASK = "What can I ask about?";

/** "MRR, account count and sessions" */
function listed(names: readonly string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * A new Production chat's "What's in your data" card: how much there is to
 * ask about, a few measures by name, and the question that has the assistant
 * walk through the rest. It stands in for showing the data model, which
 * Analysts don't see.
 */
export function DataSummaryCard({
  summary,
  disabled,
  onAsk,
}: {
  summary: PublishedDataSummary;
  disabled?: boolean;
  onAsk: (question: string) => void;
}) {
  const more = summary.measures - summary.examples.length;
  const examples =
    more > 0 ? `${summary.examples.join(", ")} and ${more} more` : listed(summary.examples);
  return (
    <section
      aria-label="What's in your data"
      className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left"
    >
      <Compass aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium">What&apos;s in your data</p>
        <p className="text-base text-muted-foreground text-pretty">
          {summary.measures === 1 ? "1 measure" : `${summary.measures} measures`} to ask about:{" "}
          {examples}.
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => onAsk(WHAT_CAN_I_ASK)}
      >
        {WHAT_CAN_I_ASK}
      </Button>
    </section>
  );
}
