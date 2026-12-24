"use client";
import { useState } from "react";
import { RiCloseLine as Close, RiErrorWarningLine as Warning } from "@remixicon/react";
import { IconButton } from "@/components/ui/button";

/**
 * Pinned above the chat when the assistant couldn't reach the query service,
 * so the member sees why a number didn't come back instead of reading it in a
 * reply. The next message tries again; dismissing hides it until then.
 */
export function QueriesBanner({ down }: { down: boolean }) {
  // Dismissed for this outage only: a later outage shows it again.
  const [dismissed, setDismissed] = useState(false);
  const [seen, setSeen] = useState(down);
  if (down !== seen) {
    setSeen(down);
    if (down) setDismissed(false);
  }
  if (!down || dismissed) return null;
  return (
    <section
      aria-label="Queries unavailable"
      role="status"
      className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-4 py-2 text-base"
    >
      <Warning aria-hidden className="size-4 shrink-0 text-draft" />
      <span className="min-w-0">
        <span className="font-medium">Queries can&apos;t run right now</span>
        <span className="text-muted-foreground">
          {" "}
          · hypequery&apos;s query service isn&apos;t reachable. Ask again in a moment; everything
          else in the chat still works.
        </span>
      </span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Dismiss"
        className="ml-auto size-7 shrink-0"
        onClick={() => setDismissed(true)}
      >
        <Close aria-hidden className="size-4" />
      </IconButton>
    </section>
  );
}
