"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { REPLAY_LIMITS, type ReplayReport } from "@/lib/deployments/impact/replay-model";
export function DraftDataReplay({
  draftId,
  publishedRevision,
  releaseIdentity,
}: {
  draftId: string;
  publishedRevision: string;
  releaseIdentity: string | null;
}) {
  const [busy, setBusy] = useState(false),
    [report, setReport] = useState<ReplayReport | null>(null),
    [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function compare() {
    if (busy || !releaseIdentity) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setReport(null);
    setError(null);
    try {
      const response = await fetch(`/api/drafts/${encodeURIComponent(draftId)}/impact/replay`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ publishedRevision, releaseIdentity }),
        signal: controller.signal,
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(
          typeof body.error === "string" ? body.error : "Could not compare query results.",
        );
      if (!controller.signal.aborted) setReport(body.replay as ReplayReport);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : "Could not compare query results.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section
      aria-labelledby="data-replay-title"
      className="space-y-3 rounded-md border border-border p-3"
    >
      <h2 id="data-replay-title" className="text-lg font-medium">
        Compare sampled results
      </h2>
      <p className="text-base leading-5 text-muted-foreground">
        Run up to {REPLAY_LIMITS.queries} recent query shapes on both models: at most 6 metered
        executions, {REPLAY_LIMITS.rows} rows per result and a {REPLAY_LIMITS.durationMs / 1000}
        -second execution budget. Queries run under your current session; tenant or access
        requirements can refuse them. Source data can change between calls.
      </p>
      {releaseIdentity ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={busy}
          loadingText="Comparing…"
          onClick={() => void compare()}
        >
          Compare recent queries
        </Button>
      ) : (
        <p className="text-base text-muted-foreground">
          Prepare a saved staging model before comparing data.
        </p>
      )}
      {error ? <ErrorNotice message={error} /> : null}
      {report ? (
        <div role="status" className="space-y-2 text-base">
          {!report.selected ? (
            <p>No recent, retained query shapes are available for the changed datasets.</p>
          ) : null}
          {report.stopped ? (
            <p>
              Comparison stopped at its deadline or was cancelled. Some results were not compared.
            </p>
          ) : null}
          <ul className="space-y-2">
            {report.results.map((result, index) => (
              <li key={index} className="flex flex-col gap-1 sm:flex-row sm:justify-between">
                <span className="font-mono">
                  {result.dataset} · sample {index + 1}
                </span>
                <span>
                  {result.outcome === "same"
                    ? "Same sampled rows"
                    : result.outcome === "different"
                      ? "Different sampled rows"
                      : result.outcome === "truncated"
                        ? "Too many rows to compare"
                        : "Not compared"}{" "}
                  · Published{" "}
                  {result.published.rows === null
                    ? result.published.status
                      ? `HTTP ${result.published.status}`
                      : "no response"
                    : `${result.published.rows} row${result.published.rows === 1 ? "" : "s"}`}{" "}
                  / Draft{" "}
                  {result.draft.rows === null
                    ? result.draft.status
                      ? `HTTP ${result.draft.status}`
                      : "no response"
                    : `${result.draft.rows} row${result.draft.rows === 1 ? "" : "s"}`}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            Only status and row comparison summaries are shown. An empty, refused or incomplete
            comparison does not prove publication is safe.
          </p>
        </div>
      ) : null}
    </section>
  );
}
