"use client";

import { useState, type ReactNode } from "react";
import type { ChatStarter } from "@hypequery/embed/internal/ui";
import { BackgroundRunPanel } from "@/components/semantic-draft/setup/background-run-panel";
import { plural } from "@/lib/text/format";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { ColumnSemanticsPanel } from "./column-semantics-panel";
import { HeldMeasureGroups } from "./held-measure-groups";

/**
 * The checks setup already ran, for later drafts to run and review again. Each
 * stays behind its chip until asked for, so the chat isn't buried. `enabled` is
 * false during setup, and until the draft has a dataset.
 */
export function useReviewTools({
  model,
  enabled,
  blocked,
}: {
  model: DraftWorkingCopy;
  enabled: boolean;
  /** Something unsaved or in progress that the checks would miss. */
  blocked: boolean;
}): { chips: ChatStarter[]; panel: ReactNode } {
  const [open, setOpen] = useState<"checks" | "columns" | null>(null);
  if (!enabled || !model.state) return { chips: [], panel: null };
  const toggle = (tool: "checks" | "columns") =>
    setOpen((current) => (current === tool ? null : tool));
  const unverified = model.state.heldMeasures ?? [];
  return {
    chips: [
      {
        // Verification doesn't hold a published project's draft back; this is where to review it.
        label: unverified.length
          ? `Review ${plural(unverified.length, "unverified measure")}`
          : "Check this model against your data",
        onSelect: () => toggle("checks"),
      },
      { label: "Set the unit for each measure", onSelect: () => toggle("columns") },
    ],
    panel:
      open === "checks" ? (
        <>
          {unverified.length ? (
            <section
              aria-label="Unverified measures"
              className="space-y-2 rounded-xl border border-border bg-card p-4 text-base"
            >
              <h3 className="font-semibold">Unverified measures</h3>
              <p className="text-base text-muted-foreground">
                hypequery couldn&apos;t confirm these numbers a second way for this version of the
                draft. They still publish; run the checks below, or ask the assistant about one, to
                clear them.
              </p>
              <HeldMeasureGroups measures={unverified} className="text-base" />
            </section>
          ) : null}
          <BackgroundRunPanel model={model} blocked={blocked} />
        </>
      ) : open === "columns" ? (
        <ColumnSemanticsPanel model={model} />
      ) : null,
  };
}
