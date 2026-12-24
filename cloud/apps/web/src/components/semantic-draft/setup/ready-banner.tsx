"use client";
import Link from "next/link";
import { useState } from "react";
import { RiCheckLine as Check, RiCloseLine as Close } from "@remixicon/react";
import { Button, IconButton } from "@/components/ui/button";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

const dismissedKey = (draftId: string) => `hq:ready-banner-dismissed:${draftId}`;

function wasDismissed(draftId: string) {
  try {
    return window.localStorage.getItem(dismissedKey(draftId)) === "1";
  } catch {
    return false;
  }
}

/**
 * Pinned above the chat once the model is ready, instead of a card after each
 * reply. Dismissable: the header's Review & publish does the same, and the
 * choice is remembered for this draft.
 */
export function ReadyBanner({ state }: { state: DraftState }) {
  const draftId = state.deploymentDraftId;
  const [dismissed, setDismissed] = useState(() => wasDismissed(draftId));
  if (dismissed) return null;
  const datasets = state.draft.datasets.length;
  const measures = state.draft.datasets.reduce((total, item) => total + item.measures.length, 0);
  return (
    <section
      aria-label="Ready to publish"
      className="flex shrink-0 items-center gap-3 border-b border-border bg-card px-4 py-2 text-base"
    >
      <Check aria-hidden className="size-4 shrink-0 text-success" />
      <span className="min-w-0 truncate">
        <span className="font-medium">Your model is ready to review and publish</span>
        <span className="text-muted-foreground">
          {" "}
          · {datasets} dataset{datasets === 1 ? "" : "s"} · {measures} measure
          {measures === 1 ? "" : "s"}
        </span>
      </span>
      <Button asChild size="sm" className="ml-auto shrink-0">
        <Link href={`/datasets/review?draft=${encodeURIComponent(draftId)}&from=chat`}>
          Review &amp; publish
        </Link>
      </Button>
      <IconButton
        type="button"
        variant="ghost"
        tooltip="Dismiss"
        className="size-7 shrink-0"
        onClick={() => {
          setDismissed(true);
          try {
            window.localStorage.setItem(dismissedKey(draftId), "1");
          } catch {}
        }}
      >
        <Close aria-hidden className="size-4" />
      </IconButton>
    </section>
  );
}
