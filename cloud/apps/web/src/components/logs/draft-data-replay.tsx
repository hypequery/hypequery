"use client";
import { useEffect, useRef, useState } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { REPLAY_LIMITS, type ReplayReport } from "@/lib/deployments/impact/replay-model";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

type ReplayResult = ReplayReport["results"][number];

const OUTCOMES: Partial<Record<ReplayResult["outcome"], string>> = {
  same: "Same sampled rows",
  different: "Different sampled rows",
  truncated: "Too many rows to compare",
};

/** What one model answered: its rows, or why there are none. */
function answerText({ rows, status }: ReplayResult["published"]) {
  if (rows !== null) return `${rows} row${rows === 1 ? "" : "s"}`;
  return status ? `HTTP ${status}` : "no response";
}

/** Runs recent query shapes on both models, when asked, and compares the sampled rows. */
export function DraftDataReplay({
  draftId,
  publishedRevision,
  releaseIdentity,
}: {
  draftId: string;
  publishedRevision: string;
  releaseIdentity: string | null;
}) {
  const [report, setReport] = useState<ReplayReport | null>(null);
  const comparing = useAsyncAction({ fallback: "Could not compare query results." });
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const compare = () =>
    comparing.run(async () => {
      const controller = new AbortController();
      pending.current = controller;
      setReport(null);
      const { replay } = await draftJson<{ replay: ReplayReport }>(
        `/api/drafts/${encodeURIComponent(draftId)}/impact/replay`,
        {
          json: { publishedRevision, releaseIdentity },
          signal: controller.signal,
          fallback: "Could not compare query results.",
        },
      );
      setReport(replay);
    });
  return (
    <section
      aria-labelledby="data-replay-title"
      className="space-y-3 rounded-md border border-border p-3"
    >
      <div className="flex items-center gap-1.5">
        <h2 id="data-replay-title" className="text-lg font-medium">
          Compare sampled results
        </h2>
        <InfoTip about="comparing sampled results">
          Each query returns up to {REPLAY_LIMITS.rows} rows, within{" "}
          {REPLAY_LIMITS.durationMs / 1000} seconds in all. Queries run under your current session;
          tenant or access requirements can refuse them. Source data can change between calls.
        </InfoTip>
      </div>
      <p className="text-base text-muted-foreground">
        Runs up to {REPLAY_LIMITS.queries} recent queries on both models: at most 6 metered
        executions.
      </p>
      {releaseIdentity ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={comparing.running}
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
      {comparing.error ? <ErrorNotice message={comparing.error} /> : null}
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
                  {OUTCOMES[result.outcome] ?? "Not compared"} · Published{" "}
                  {answerText(result.published)} / Draft {answerText(result.draft)}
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
