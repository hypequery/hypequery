"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  RiErrorWarningLine as Warning,
  RiLoader4Line as Spinner,
  RiRefreshLine as Refresh,
} from "@remixicon/react";
import Link from "next/link";
import { Button, IconButton } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import type { StagingStatus } from "@/components/semantic-draft/checks/use-auto-staging";
import { confirmMeasures } from "../checks/confirm-measures";
import { useTellAssistant } from "@/components/assistant/tell-assistant";
import { NO_LIMITS_REASON, RunChecksAnyway } from "./run-checks-anyway";
import { heldGroups, heldReasonLink } from "@/lib/semantic-draft/checks/held-reasons";
import { HeldReason } from "@/components/semantic-draft/checks/held-reason";
import { useMeasureReview, type MeasureReview } from "../checks/measure-review-queue";
import { MeasureComputes, measureRowOf } from "../checks/measure-summary";

/** Where setup ends, with the measures to review (C2) in the same card. */
export function SetupEnd({
  model,
  staging,
  reviewable,
  afterReady,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  /** Nothing else is being asked, so measures can be reviewed. */
  reviewable: boolean;
  /** Shown under the ready card once nothing is left to review. */
  afterReady?: ReactNode;
}) {
  const review = useMeasureReview({
    model,
    disabled: model.busy || model.readOnly || staging.kind === "preparing",
    // Confirmations (from the buttons or the chat) don't move the revision.
    refresh: `${model.state!.revision}:${model.state!.schema.measureConfirmations?.length ?? 0}:${staging.kind}`,
    enabled: reviewable && (staging.kind === "ready" || staging.kind === "unverified"),
    // Once nothing is unverified, the review is the next step on its own.
    inline: staging.kind === "ready",
    // Inside the unverified card, only the measures it lists; the rest come after.
    only: staging.kind === "unverified" ? staging.measures : undefined,
  });
  return (
    <>
      <SetupReady model={model} staging={staging} review={review} />
      {staging.kind === "ready" && !review.count ? afterReady : null}
    </>
  );
}

const reviewButton = (review: MeasureReview | undefined, disabled: boolean) =>
  review && review.count > 0 && !review.open ? (
    <Button type="button" size="sm" disabled={disabled} onClick={review.start}>
      Review them
    </Button>
  ) : null;

/**
 * Where setup ends: ready to review and publish, or a warning (with its reason)
 * about measures the app couldn't verify, accepted in one step. Never an error.
 */
export function SetupReady({
  model,
  staging,
  review,
}: {
  model: DraftWorkingCopy;
  staging: StagingStatus;
  review?: MeasureReview;
}) {
  const state = model.state!;
  const latest = useRef(model);
  useEffect(() => {
    latest.current = model;
  });
  // Which of the card's two acceptances is running, if either.
  const [accepting, setAccepting] = useState<false | "verified" | "unverified">(false);
  const [error, setError] = useState<string | null>(null);
  const tell = useTellAssistant({ subject: "the unverified measures", disabled: model.busy });
  const datasets = state.draft.datasets.length;
  const measures = state.draft.datasets.reduce((total, item) => total + item.measures.length, 0);
  const summary = `${datasets} dataset${datasets === 1 ? "" : "s"} · ${measures} measure${measures === 1 ? "" : "s"}`;

  if (staging.kind === "unverified") {
    const groups = heldGroups(staging.measures);
    // Confirming is all that held them, so save straight away: the save checks again on the
    // server with the stored results, and nothing reruns against ClickHouse here.
    const accept = async (as: "verified" | "unverified" = "unverified") => {
      setAccepting(as);
      setError(null);
      try {
        await confirmMeasures(
          state.deploymentDraftId,
          staging.measures,
          undefined,
          as === "verified",
        );
        const saved = state.draftIdentity
          ? await latest.current.doSave(state.draftIdentity, { quiet: true })
          : null;
        await latest.current.reload();
        if (!saved)
          setError("Accepted, but the draft couldn't be saved yet. Check again to retry.");
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "Could not accept these measures.");
      } finally {
        setAccepting(false);
      }
    };
    return (
      <section
        aria-label="Unverified measures"
        className="space-y-4 rounded-xl border border-draft/40 bg-card p-4 text-base"
      >
        <div className="space-y-1">
          <p className="flex items-center gap-2 font-medium">
            <Warning aria-hidden className="size-4 shrink-0 text-draft" />
            {staging.count} measure{staging.count === 1 ? "" : "s"} can&apos;t be verified
            automatically
          </p>
          <p className="pl-6 text-muted-foreground">
            These couldn&apos;t be checked automatically. Reasons are listed with each. Review them
            manually.
          </p>
        </div>
        {/* Grouped by why the app couldn't verify them, each with what it computes, so
            accepting one is an informed choice. A long list scrolls; the actions stay in view. */}
        <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
          {groups.map((group) => (
            <div key={group.reason} className="space-y-1.5">
              <p className="text-base font-medium text-foreground">
                <HeldReason text={group.reason} />
                {heldReasonLink(group.reason) ? (
                  <>
                    {" · "}
                    <Link
                      href={heldReasonLink(group.reason)!.href}
                      className="font-normal text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      {heldReasonLink(group.reason)!.label}
                    </Link>
                  </>
                ) : null}
              </p>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {group.measures.map((item) => {
                  const row = measureRowOf(state.draft, item.dataset, item.measure);
                  return (
                    <li key={`${item.dataset}.${item.measure}`} className="space-y-0.5 px-3 py-2">
                      {/* The name once, then what it computes; the dataset says where. */}
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium">{row?.label ?? item.measure}</span>
                        <span className="shrink-0 text-base text-muted-foreground">
                          {item.dataset}
                        </span>
                      </div>
                      {row ? <MeasureComputes row={row} /> : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          {reviewButton(review, model.busy || Boolean(accepting))}
          {staging.confirmable && state.canVerifyMeasures ? (
            // An Owner or Admin's confirmation counts as verification (0014, 2026-11-20).
            <Button
              type="button"
              size="sm"
              loading={accepting === "verified"}
              disabled={model.busy || Boolean(accepting)}
              onClick={() => void accept("verified")}
            >
              Confirm as correct
            </Button>
          ) : null}
          {staging.confirmable ? (
            <Button
              type="button"
              size="sm"
              variant={review?.count || state.canVerifyMeasures ? "outline" : "default"}
              loading={accepting === "unverified"}
              disabled={model.busy || Boolean(accepting)}
              onClick={() => void accept()}
            >
              Accept as unverified
            </Button>
          ) : null}
          <span className="ml-auto flex items-center gap-1">
            {/* Checks rerun when the model changes; after a ClickHouse settings change, ask. */}
            <IconButton
              type="button"
              variant="ghost"
              aria-label="Check again"
              tooltip="Check again"
              className="size-8"
              loading={model.checking}
              disabled={model.busy || Boolean(accepting)}
              onClick={() => void model.runChecks({ fresh: true })}
            >
              <Refresh aria-hidden className="size-4" />
            </IconButton>
            {tell.trigger}
          </span>
        </div>
        {tell.panel}
        {state.canVerifyMeasures && groups.some((group) => group.reason === NO_LIMITS_REASON) ? (
          <RunChecksAnyway
            disabled={model.busy || Boolean(accepting)}
            onAllowed={() => model.runChecks({ fresh: true })}
          />
        ) : null}
        {review?.panel}
        {error ? <ErrorNotice message={error} /> : null}
      </section>
    );
  }
  if (staging.kind === "ready" && review?.count)
    return (
      <section
        aria-label="Needs review"
        className="space-y-4 rounded-xl border border-draft/40 bg-card p-4 text-base"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="flex items-center gap-2 font-medium">
              <Warning aria-hidden className="size-4 shrink-0 text-draft" />
              {review.count} measure{review.count === 1 ? "" : "s"} to double-check
            </p>
            <p className="pl-6 text-muted-foreground">
              Check what each one computes. Looks right confirms it; anything else goes to the
              assistant.
            </p>
          </div>
          {/* One click for the lot; measures a check found wrong stay to change. */}
          {review.confirmable > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={review.confirming}
              disabled={model.busy || model.readOnly}
              onClick={() => void review.confirmAll()}
            >
              {review.confirmable === review.count
                ? "Looks right for all"
                : `Looks right for ${review.confirmable}`}
            </Button>
          ) : null}
        </div>
        {/* Review & publish is the banner pinned above the chat, not repeated here. */}
        {review.panel}
      </section>
    );
  // Ready with nothing to review: the banner pinned above the chat says so.
  if (staging.kind === "ready") return null;
  // The chat's own "Couldn't reach ClickHouse" card covers a failing connection check.
  if (
    staging.kind === "unreachable" &&
    model.checked?.gates.some((gate) => !gate.ok && gate.unreachable)
  )
    return null;
  if (staging.kind === "unreachable")
    return (
      <p
        role="status"
        className="flex flex-wrap items-center gap-2 text-base text-muted-foreground"
      >
        Couldn&apos;t run the checks against ClickHouse. Trying again shortly.
        <IconButton
          type="button"
          variant="ghost"
          aria-label="Check again"
          tooltip="Check again"
          className="size-8"
          loading={model.checking}
          disabled={model.busy}
          onClick={() => void model.runChecks({ fresh: true })}
        >
          <Refresh aria-hidden className="size-4" />
        </IconButton>
      </p>
    );
  // Only while checks actually run; the short pause before them shows nothing.
  if (staging.kind === "preparing")
    return (
      <p role="status" className="flex items-center gap-2 text-base text-muted-foreground">
        <Spinner aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        Checking {summary} against ClickHouse before review…
      </p>
    );
  return null;
}
