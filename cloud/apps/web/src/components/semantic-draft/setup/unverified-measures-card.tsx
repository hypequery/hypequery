"use client";

import Link from "next/link";
import { RiErrorWarningLine as Warning } from "@remixicon/react";
import type { useTellAssistant } from "@/components/assistant/tell-assistant";
import { HeldReason } from "@/components/semantic-draft/checks/held-reason";
import type { MeasureReview } from "@/components/semantic-draft/checks/measure-review-queue";
import { MeasureComputes, measureRowOf } from "@/components/semantic-draft/checks/measure-summary";
import type { StagingStatus } from "@/components/semantic-draft/checks/use-auto-staging";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { heldGroups, heldReasonLink } from "@/lib/semantic-draft/checks/held-reasons";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { plural } from "@/lib/text/format";
import { CheckAgainButton } from "./check-again-button";
import { NO_LIMITS_REASON, RunChecksAnyway } from "./run-checks-anyway";
import type { useAcceptMeasures } from "./use-accept-measures";

/** The measures held for one reason, each with what it computes and its dataset. */
function MeasureGroup({
  group,
  contract,
}: {
  group: ReturnType<typeof heldGroups>[number];
  contract: DraftState["draft"];
}) {
  const link = heldReasonLink(group.reason);
  return (
    <div className="space-y-1.5">
      <p className="text-base font-medium text-foreground">
        <HeldReason text={group.reason} />
        {link ? (
          <>
            {" · "}
            <Link
              href={link.href}
              className="font-normal text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              {link.label}
            </Link>
          </>
        ) : null}
      </p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {group.measures.map((item) => {
          const row = measureRowOf(contract, item.dataset, item.measure);
          return (
            <li key={`${item.dataset}.${item.measure}`} className="space-y-0.5 px-3 py-2">
              {/* The name once, then what it computes; the dataset says where. */}
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate font-medium">{row?.label ?? item.measure}</span>
                <span className="shrink-0 text-base text-muted-foreground">{item.dataset}</span>
              </div>
              {row ? <MeasureComputes row={row} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Measures the app couldn't verify, grouped by why, accepted in one step. A
 * warning, never an error: the draft can go live once they are accepted.
 */
export function UnverifiedMeasuresCard({
  model,
  staging,
  acceptance,
  tell,
  review,
}: {
  model: DraftWorkingCopy;
  staging: Extract<StagingStatus, { kind: "unverified" }>;
  acceptance: ReturnType<typeof useAcceptMeasures>;
  tell: ReturnType<typeof useTellAssistant>;
  review?: MeasureReview;
}) {
  const state = model.state!;
  const { accept, running, isRunning, error } = acceptance;
  const groups = heldGroups(staging.measures);
  const disabled = model.busy || running;
  return (
    <section
      aria-label="Unverified measures"
      className="space-y-4 rounded-xl border border-draft/40 bg-card p-4 text-base"
    >
      <div className="space-y-1">
        <p className="flex items-center gap-2 font-medium">
          <Warning aria-hidden className="size-4 shrink-0 text-draft" />
          {plural(staging.count, "measure")} can&apos;t be verified automatically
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
          <MeasureGroup key={group.reason} group={group} contract={state.draft} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {review && review.count > 0 && !review.open ? (
          <Button type="button" size="sm" disabled={disabled} onClick={review.start}>
            Review them
          </Button>
        ) : null}
        {staging.confirmable && state.canVerifyMeasures ? (
          // An Owner or Admin's confirmation counts as verification (0014, 2026-11-20).
          <Button
            type="button"
            size="sm"
            loading={isRunning("verified")}
            disabled={disabled}
            onClick={() => accept(staging.measures, "verified")}
          >
            Confirm as correct
          </Button>
        ) : null}
        {staging.confirmable ? (
          <Button
            type="button"
            size="sm"
            variant={review?.count || state.canVerifyMeasures ? "outline" : "default"}
            loading={isRunning("unverified")}
            disabled={disabled}
            onClick={() => accept(staging.measures, "unverified")}
          >
            Accept as unverified
          </Button>
        ) : null}
        <span className="ml-auto flex items-center gap-1">
          {/* Checks rerun when the model changes; after a ClickHouse settings change, ask. */}
          <CheckAgainButton model={model} disabled={disabled} />
          {tell.trigger}
        </span>
      </div>
      {tell.panel}
      {state.canVerifyMeasures && groups.some((group) => group.reason === NO_LIMITS_REASON) ? (
        <RunChecksAnyway disabled={disabled} onAllowed={() => model.runChecks({ fresh: true })} />
      ) : null}
      {review?.panel}
      {error ? <ErrorNotice message={error} /> : null}
    </section>
  );
}
