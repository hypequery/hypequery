"use client";
import { useState } from "react";
import { RiErrorWarningLine as Warning } from "@remixicon/react";
import { SetupBanner } from "./setup-banner";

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
    <SetupBanner
      label="Queries unavailable"
      role="status"
      icon={<Warning aria-hidden className="size-4 shrink-0 text-draft" />}
      title="Queries can't run right now"
      onDismiss={() => setDismissed(true)}
    >
      hypequery&apos;s query service isn&apos;t reachable. Ask again in a moment; everything else in
      the chat still works.
    </SetupBanner>
  );
}
