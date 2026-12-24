"use client";
import { useState } from "react";
import { TurnSteps, type TurnStep } from "@hypequery/embed/internal/ui";

/**
 * A one-line summary that expands to its steps: the chat's way to keep detail
 * out of sight. The steps mount when opened, so their entrance animation runs
 * where it can be seen rather than leaving them faded out in a closed panel.
 */
export function StepsDisclosure({ summary, steps }: { summary: string; steps: TurnStep[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="text-base text-muted-foreground"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer hover:text-foreground">{summary}</summary>
      {open ? (
        <div className="mt-2">
          <TurnSteps steps={steps} />
        </div>
      ) : null}
    </details>
  );
}
