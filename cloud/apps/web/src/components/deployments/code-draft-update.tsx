"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import {
  DraftReviewPage,
  DraftConflictContent,
} from "@/components/semantic-draft/review/draft-review-page";
import { DraftReviewComparison } from "@/components/semantic-draft/review/draft-review-comparison";
import { draftErrorMessage, errorOf } from "@/lib/semantic-draft/client/fetch";
import type { DraftReview } from "@/lib/deployments/draft-review";

export function CodeDraftUpdate({ draftId }: { draftId: string }) {
  const router = useRouter();
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState<{
    key: string;
    review?: DraftReview;
    error?: string;
  } | null>(null);
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = `${draftId}:${generation}`;
  const current = loaded?.key === key ? loaded : null;
  const review = current?.review;
  const canRefresh =
    review?.source === "code" &&
    review.stale &&
    !review.archived &&
    Boolean(review.releaseIdentity);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/drafts/${encodeURIComponent(draftId)}/review`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(await errorOf(response, "Could not load this code draft."));
        const body = (await response.json()) as { review: DraftReview };
        if (!controller.signal.aborted) setLoaded({ key, review: body.review });
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setLoaded({ key, error: draftErrorMessage(failure, "Could not load this code draft.") });
      });
    return () => controller.abort();
  }, [draftId, key]);

  async function refreshBase() {
    if (!review || !canRefresh || busy || error || acknowledged !== key) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/refresh-base`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expectedBaseRevision: review.baseRevision,
          expectedPublishedRevision: review.expectedRevision,
          expectedReleaseIdentity: review.releaseIdentity,
        }),
      });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not refresh this code draft."));
      window.dispatchEvent(new Event("hypequery:drafts-refresh"));
      router.push(`/datasets/review?draft=${encodeURIComponent(draftId)}`);
      router.refresh();
    } catch (failure) {
      setError(draftErrorMessage(failure, "Could not refresh this code draft."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DraftReviewPage page="conflicts" draftId={draftId}>
      <DraftConflictContent>
        <h2 className="text-lg font-semibold">
          Update code draft{review ? `: ${review.name}` : ""}
        </h2>
        {!current ? (
          <p role="status" className="text-base text-muted-foreground">
            Loading the saved draft and Production…
          </p>
        ) : null}
        {current?.error || error ? <ErrorNotice message={(error ?? current?.error)!} /> : null}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setError(null);
            setAcknowledged(null);
            setGeneration((value) => value + 1);
          }}
        >
          Reload latest upload and Production
        </Button>
        {review?.source === "code" && !review.archived ? (
          <>
            <p className="text-base text-muted-foreground">
              Incorporate the current Production model in your repository, then deploy your changes
              to the same named draft. hypequery compares the saved upload below; it does not merge
              your source files.
            </p>
            <CopyableCodeBlock
              label="Update the saved draft"
              language="shell"
              code={`hypequery deploy analytics/cloud.ts --draft '${review.name.replaceAll("'", `'"'"'`)}'`}
            />
            <p className="text-base text-text-dim">
              Use a CLI release supporting named drafts, and your project&apos;s entrypoint. Reload
              after uploading. Test this draft&apos;s staging endpoint before publishing.
            </p>
            <p className="break-all font-mono text-base text-text-dim">
              Saved upload: {review.releaseIdentity}
              <br />
              Production revision: {review.expectedRevision ?? "No published model"}
            </p>
            {canRefresh ? (
              <>
                <label className="flex items-start gap-2 text-base">
                  <Checkbox
                    checked={acknowledged === key}
                    disabled={busy || Boolean(error)}
                    onChange={(event) => setAcknowledged(event.target.checked ? key : null)}
                  />
                  <span>
                    I reviewed this saved upload against current Production and incorporated the
                    changes I want to keep. Publishing will replace the Production model with this
                    draft.
                  </span>
                </label>
                <Button
                  size="sm"
                  disabled={acknowledged !== key || busy || Boolean(error)}
                  loading={busy}
                  loadingText="Updating…"
                  onClick={() => void refreshBase()}
                >
                  Use current Production as base
                </Button>
              </>
            ) : (
              <Button asChild size="sm">
                <Link href={`/datasets/review?draft=${encodeURIComponent(draftId)}`}>
                  Continue to review
                </Link>
              </Button>
            )}
          </>
        ) : review ? (
          <p role="alert" className="text-base">
            Only active code drafts can use this update workflow.
          </p>
        ) : null}
      </DraftConflictContent>
      {review?.source === "code" ? <DraftReviewComparison review={review} /> : null}
    </DraftReviewPage>
  );
}
