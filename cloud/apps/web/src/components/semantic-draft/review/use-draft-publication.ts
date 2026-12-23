"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { errorMessage } from "@/lib/client/error-message";
import { useAsyncAction } from "@/lib/client/use-async-action";
import type { DraftReview } from "@/lib/deployments/draft-review";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { publishPassing, readPassing, type PassingPreview } from "./publish-passing";

export const readReview = async (draftId: string, fallback: string, signal?: AbortSignal) =>
  (
    await draftJson<{ review: DraftReview }>(`/api/drafts/${encodeURIComponent(draftId)}/review`, {
      signal,
      fallback,
    })
  ).review;

/** What one confirmation is about: a review whose models haven't changed since. */
export const reviewKeyOf = (loadKey: string, review: DraftReview) =>
  [loadKey, review.releaseIdentity, review.expectedRevision, review.workingIdentity ?? ""].join(
    ":",
  );

/** Whether `next` is `review` with its draft saved as `releaseIdentity`, ready to publish. */
const isReviewOf = (next: DraftReview, review: DraftReview, releaseIdentity: string) =>
  next.canPublish &&
  next.releaseIdentity === releaseIdentity &&
  next.expectedRevision === review.expectedRevision &&
  next.workingIdentity === review.workingIdentity;

/**
 * Publishing a reviewed draft: saves and checks it when it needs that, asks,
 * then promotes exactly what was reviewed. When only some measures are ready
 * it offers those instead. Failures show as toasts, most with "Refresh review".
 */
export function useDraftPublication({
  draftId,
  loadKey,
  review,
  setReview,
  refresh,
}: {
  draftId: string;
  /** Names the load `review` came from (`useServerSeeded`'s key). */
  loadKey: string;
  review: DraftReview | undefined;
  setReview: (review: DraftReview) => void;
  refresh: () => void;
}) {
  const router = useRouter();
  const action = useAsyncAction();
  // Navigation is asynchronous: Publish stays locked until the page unmounts.
  const [leaving, setLeaving] = useState(false);
  // The review being confirmed; a refreshed one has another key, and asks again.
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  // Some measures held: what would go live without them.
  const [partial, setPartial] = useState<PassingPreview | null>(null);
  const busy = action.running || leaving;
  const reviewKey = review ? reviewKeyOf(loadKey, review) : null;
  // The server's answer: some measures held, and the rest can go live on their own.
  const held = review?.source === "chat" && Boolean(review.readyOnly);

  /**
   * Publishing changes the shell too (its drafts, Production, and after the first its
   * navigation), and layouts don't re-render on navigation: the refresh queued
   * behind the push renders the destination's whole tree, shell included.
   */
  const leaveFor = (href: string) => {
    setLeaving(true);
    router.push(href);
    router.refresh();
  };

  const attempt = (failed: string, task: () => Promise<void>, { stale = false } = {}) =>
    action.run(async () => {
      try {
        await task();
      } catch (failure) {
        if (stale) setConfirmingKey(null);
        toast.error(failed, {
          description: errorMessage(failure),
          duration: 10_000,
          // The draft or Production may have moved on since the review loaded.
          ...(stale ? { action: { label: "Refresh review", onClick: refresh } } : {}),
        });
      }
    });

  const offerReady = () =>
    attempt("Couldn’t check what’s ready", async () => setPartial(await readPassing(draftId)));

  const publishReady = () => {
    if (!partial || busy) return;
    return attempt("Couldn’t publish", async () => {
      await publishPassing(draftId, partial);
      leaveFor(`/chat?published=1&heldDraft=${encodeURIComponent(draftId)}`);
    });
  };

  /** Saves the draft and checks it, then shows the review of exactly what was saved. */
  const prepare = (reviewed: DraftReview) =>
    attempt(
      "Couldn’t validate draft",
      async () => {
        const saved = await draftJson<{ releaseIdentity: string }>(
          `/api/drafts/${encodeURIComponent(draftId)}/save`,
          {
            json: {
              expectedRevision: reviewed.workingRevision,
              expectedDraftIdentity: reviewed.workingIdentity,
            },
            fallback: "Could not validate the draft.",
            contract: reviewed.after,
          },
        );
        const next = await readReview(draftId, "Could not refresh the publication review.");
        if (!isReviewOf(next, reviewed, saved.releaseIdentity))
          throw new Error("The draft or production changed. Refresh the review before publishing.");
        setReview(next);
        setConfirmingKey(reviewKeyOf(loadKey, next));
        announceDraftsChanged();
      },
      { stale: true },
    );

  const requestPublish = () => {
    if (busy) return;
    if (held) return offerReady();
    if (!review) return;
    if (review.canPrepare) return prepare(review);
    if (review.canPublish) setConfirmingKey(reviewKey);
  };

  const publish = () => {
    if (!review?.canPublish || busy) return;
    return attempt(
      "Couldn’t publish draft",
      async () => {
        const result = await draftJson<{ draftArchived?: boolean }>(
          `/api/drafts/${encodeURIComponent(draftId)}/promote`,
          {
            json: {
              releaseIdentity: review.releaseIdentity,
              expectedRevision: review.expectedRevision,
              ...(review.source === "chat"
                ? { expectedWorkingRevision: review.workingRevision }
                : {}),
              // The dialog said so before the user confirmed.
              ...(review.replacesCloudModel ? { takeOwnership: true } : {}),
            },
            fallback: "Could not publish the draft.",
          },
        );
        // The first publication lands in the Production chat, which opens with "You're live".
        if (!review.expectedRevision) return leaveFor("/chat?published=1");
        // Where to go next is the page itself; the toast just confirms it.
        toast.success(
          result.draftArchived ? "Draft published. Draft archived." : "Draft published.",
        );
        leaveFor("/datasets");
      },
      { stale: true },
    );
  };

  return {
    busy,
    canRequest: Boolean(review?.canPublish || review?.canPrepare || held),
    reviewKey,
    requestPublish,
    confirming: confirmingKey !== null && confirmingKey === reviewKey,
    publish,
    cancel: () => setConfirmingKey(null),
    partial,
    publishReady,
    cancelPartial: () => setPartial(null),
  };
}
