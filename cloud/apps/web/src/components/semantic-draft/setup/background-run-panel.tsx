"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { runProgress } from "@/lib/semantic-draft/runs/state";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { errorOf } from "@/lib/semantic-draft/client/fetch";
import { isActiveRun } from "@/lib/semantic-draft/runs/status";
import { usePoll } from "../../../lib/client/use-poll";

type Progress = ReturnType<typeof runProgress>;
type Snapshot = { run: Progress | null; revision: number; canManage: boolean };
const checkLabels = {
  grain: "Row grain",
  semantics: "Column meanings",
  measures: "Measures",
  joins: "Possible joins",
  history: "Query history",
  anchor: "Reference numbers",
};

/** Polls persisted progress only; bounded work is scheduled by the server. */
export function BackgroundRunPanel({
  model,
  blocked = false,
}: {
  model: DraftWorkingCopy;
  blocked?: boolean;
}) {
  const state = model.state!;
  const endpoint = `/api/semantic-draft/runs?${new URLSearchParams({
    draft: state.deploymentDraftId,
  })}`;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  // A failed poll is retried with backoff; only repeated failures show, and Refresh starts again.
  const { error: statusError, refresh } = usePoll(
    `${endpoint}#${state.revision}`,
    async (signal) => {
      // An action in flight refreshes when it ends.
      if (operation.current) return null;
      const response = await fetch(endpoint, { cache: "no-store", signal });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not load onboarding progress."));
      const result = (await response.json()) as Snapshot;
      if (operation.current) return null;
      setSnapshot(result);
      return result.run && isActiveRun(result.run.status) ? 3_000 : null;
    },
    { errorMessage: "Could not load onboarding progress." },
  );

  const act = async (action: "start" | "resume" | "cancel") => {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action,
          revision: action === "cancel" ? snapshot?.revision : state.revision,
          ...(snapshot?.run ? { runId: snapshot.run.id } : {}),
        }),
      });
      if (!response.ok)
        throw new Error(await errorOf(response, "Could not update the onboarding run."));
      const result = (await response.json()) as Omit<Snapshot, "canManage">;
      setSnapshot((current) => ({ ...result, canManage: current?.canManage ?? false }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update the onboarding run.");
    } finally {
      operation.current = false;
      setBusy(false);
      refresh();
    }
  };
  const run = snapshot?.run;
  const active = run && isActiveRun(run.status);
  // Cancelled and paused runs keep their finished checks, so both resume.
  const resumable = run?.status === "paused" || run?.status === "cancelled";
  const stale = snapshot && snapshot.revision !== state.revision;
  const disabled = busy || model.busy || model.checking || model.readOnly || blocked;
  return (
    <section
      aria-label="Background onboarding checks"
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-base"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Background onboarding checks</h3>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={refresh}>
            Refresh progress
          </Button>
          {snapshot?.canManage && !active ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || Boolean(stale)}
              loading={busy}
              onClick={() => void act(resumable ? "resume" : "start")}
            >
              {resumable ? "Resume checks" : run ? "Run checks again" : "Start checks"}
            </Button>
          ) : null}
          {snapshot?.canManage && resumable ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled || Boolean(stale)}
              onClick={() => void act("start")}
            >
              Recheck all
            </Button>
          ) : null}
          {snapshot?.canManage && active ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || model.readOnly}
              onClick={() => void act("cancel")}
            >
              Cancel checks
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-base text-muted-foreground">
        Checks save their progress in the background. Resume keeps finished checks whose inputs
        still match. Run checks again and Recheck all start every check afresh. Observations and
        skipped checks are not verification passes; query history requires your existing opt-in.
      </p>
      {error || statusError ? (
        <ErrorNotice message={(error ?? statusError)!} onRetry={error ? undefined : refresh} />
      ) : null}
      {!snapshot && !statusError ? (
        <p role="status" className="text-base text-muted-foreground">
          Loading progress…
        </p>
      ) : null}
      {stale ? (
        <div className="flex flex-wrap items-center gap-2 text-base">
          <p>
            Saved check results or draft changes are available. Save or cancel local edits before
            loading them.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void model.reload()}
          >
            Load check results
          </Button>
        </div>
      ) : null}
      {run ? (
        <>
          <div role="status" aria-live="polite" className="text-base">
            <p className="capitalize">
              {run.status} · {run.coverage.finished} of {run.coverage.total} checks finished
            </p>
            {run.reason ? <p>{run.reason}</p> : null}
            {resumable ? <p>Resume to continue the next bounded batch.</p> : null}
          </div>
          <progress
            aria-label="Onboarding check completion"
            value={run.coverage.finished}
            max={Math.max(1, run.coverage.total)}
            className="h-2 w-full"
          />
          <p className="text-base text-muted-foreground">
            {run.coverage.passed} passed · {run.coverage.findings} findings ·{" "}
            {run.coverage.observed} observations · {run.coverage.skipped} skipped
          </p>
          <details className="text-base">
            <summary className="cursor-pointer">Check coverage</summary>
            <ul className="mt-2 space-y-2">
              {run.cells.map((cell) => (
                <li key={cell.id}>
                  <span className="font-medium">
                    {checkLabels[cell.check]}
                    {cell.table ? ` · ${cell.table}` : ""}
                  </span>
                  : {cell.status}
                  {cell.reason ? <p className="text-muted-foreground">{cell.reason}</p> : null}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : snapshot ? (
        <p className="text-base text-muted-foreground">
          No background checks have started for this draft.
        </p>
      ) : null}
      {snapshot && !snapshot.canManage ? (
        <p className="text-base text-muted-foreground">
          A project editor can start or resume these checks.
        </p>
      ) : null}
    </section>
  );
}
