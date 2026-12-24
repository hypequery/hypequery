"use client";
import Link from "next/link";
import { useState } from "react";
import { RiCheckLine as Check } from "@remixicon/react";
import { draftReviewFromChatHref } from "@/components/app/workspace-selection";
import { Button } from "@/components/ui/button";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { modelSize } from "./model-size";
import { SetupBanner } from "./setup-banner";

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
  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(dismissedKey(draftId), "1");
    } catch {
      /* Without storage it shows again after a reload. */
    }
  };
  return (
    <SetupBanner
      label="Ready to publish"
      icon={<Check aria-hidden className="size-4 shrink-0 text-success" />}
      title="Your model is ready to review and publish"
      action={
        <Button asChild size="sm">
          <Link href={draftReviewFromChatHref(draftId)}>Review &amp; publish</Link>
        </Button>
      }
      onDismiss={dismiss}
    >
      {modelSize(state.draft)}
    </SetupBanner>
  );
}
