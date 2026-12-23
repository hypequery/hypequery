"use client";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { useState } from "react";
import { MeasureCheckResults } from "./measure-check-results";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { JoinCandidate } from "@hypequery/onboard-engine/join-candidates";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { draftFetch } from "../../../lib/semantic-draft/client/fetch";
import { relationshipKeys } from "@/lib/semantic-draft/contract/relationship-keys";
import { useAsyncAction } from "@/lib/client/use-async-action";

/**
 * Measured join proposals still waiting for the member's decision. A join the
 * draft already has (the assistant adds settled ones while drafting) is
 * not asked about again.
 */
export function pendingJoins(state: DraftState): JoinCandidate[] {
  const drafted = (state.draft?.datasets ?? []).flatMap((dataset) =>
    dataset.relationships.flatMap((relationship) => {
      const keys = relationshipKeys(state.draft, dataset.name, relationship);
      return keys ? [keys] : [];
    }),
  );
  return (state.schema?.joinCandidates?.candidates ?? []).filter(
    (candidate) =>
      candidate.outcome === "proposed" &&
      !candidate.decision &&
      !drafted.some(
        (keys) =>
          keys.child.table === candidate.child.table &&
          keys.child.column === candidate.child.column &&
          keys.parent.table === candidate.parent.table &&
          keys.parent.column === candidate.parent.column,
      ),
  );
}

const percent = (value: number | undefined) =>
  value === undefined ? null : `${Math.round(value * 100)}%`;

/**
 * One suggested join, asked like any other decision. Adding it runs the
 * fan-out check first; nothing changes the model without that acceptance.
 * All proof is rendered directly from the customer-owned server snapshot.
 */
export function JoinDecision({
  model,
  candidate,
  index,
  total,
}: {
  model: DraftWorkingCopy;
  candidate: JoinCandidate;
  index: number;
  total: number;
}) {
  const [running, setRunning] = useState<"accept" | "reject" | null>(null);
  const decision = useAsyncAction({ fallback: "Could not update this join." });
  const { error } = decision;
  const state = model.state!;
  const decide = (action: "accept" | "reject") => {
    if (model.busy || model.readOnly) return;
    // One decision at a time; the editor stays locked until this one ends.
    return decision.run(async () => {
      setRunning(action);
      const end = model.beginBusy();
      try {
        const response = await draftFetch(
          state.deploymentDraftId,
          "/api/semantic-draft/join-candidates",
          { method: "POST", json: { action, revision: state.revision, candidateId: candidate.id } },
        );
        const result = (await response.json().catch(() => ({}))) as { error?: string };
        // A failed acceptance can still persist fresh failed evidence for review.
        if (response.ok || response.status === 422) await model.reload();
        if (!response.ok) throw new Error(result.error ?? "Could not update this join.");
      } finally {
        setRunning(null);
        end();
      }
    });
  };
  const disabled = Boolean(running) || model.busy || model.readOnly;
  const { child, parent } = candidate;
  const matched = percent(candidate.containment);
  return (
    <section
      aria-label="Before publishing"
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-base"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">
          Join {child.table} to {parent.table}?
        </h2>
        {total > 1 ? (
          <span className="shrink-0 text-base text-muted-foreground">
            {index + 1} of {total}
          </span>
        ) : null}
      </div>
      <p>
        <code className="font-mono">
          {child.table}.{child.column}
        </code>{" "}
        looks like it points to{" "}
        <code className="font-mono">
          {parent.table}.{parent.column}
        </code>
        {matched ? `: ${matched} of sampled keys match` : ""}. Adding it lets you break{" "}
        {child.table} measures down by {parent.table}.
      </p>
      {candidate.acceptanceBlocked ? (
        <p className="text-destructive">{candidate.acceptanceBlocked}</p>
      ) : null}
      {candidate.fanOutProof ? (
        <div className="text-base">
          <p>Fan-out check against a temporary relationship:</p>
          <MeasureCheckResults checks={candidate.fanOutProof} />
        </div>
      ) : null}
      {candidate.proof ? (
        <details className="text-base text-muted-foreground">
          <summary className="cursor-pointer">How this was measured</summary>
          <p className="mt-1">{candidate.reason}</p>
          <p>
            Parent uniqueness: {percent(candidate.parentUniqueness) ?? "not measured"} ·
            cardinality: {candidate.cardinality ?? "unknown"}. Checked {candidate.proof.at}.
          </p>
          <CopyableCodeBlock
            label="Query"
            code={candidate.proof.sql}
            language="sql"
            className="mt-2"
          />
        </details>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || Boolean(candidate.acceptanceBlocked)}
          loading={running === "accept"}
          loadingText="Checking fan-out…"
          onClick={() => void decide("accept")}
        >
          Add join
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => void decide("reject")}
        >
          Don&apos;t join
        </Button>
      </div>
      {error ? <ErrorNotice message={error} /> : null}
    </section>
  );
}
