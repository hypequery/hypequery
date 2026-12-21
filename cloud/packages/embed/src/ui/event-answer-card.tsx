"use client";
import { useState, type ReactNode } from "react";
import type { Answer, Row } from "../protocol";
import { AnswerMenu } from "./answer-menu";
import { useAnswerSource, type AnswerRows, type AnswerSource } from "./answer-source";
import { AnswerTable } from "./charts/tables";
import { ChartSkeleton } from "./charts/skeleton";
import { describeEventOperation, EventAnalysisView } from "./charts/event-analysis";
import type { EventOperation } from "./dashboard/lib/event-tile";
import { QueryError, RequestId } from "./query-error";
import {
  createQueryQueue,
  createRecentCache,
  useQueuedQuery,
  type RecentCache,
} from "./use-queued-query";
import { useNearViewport } from "./use-near-viewport";
import { cn } from "./utils";

/**
 * A funnel or retention answer (AN-V3): a card that runs its operation on the
 * dataset's events route and draws the result, with the table and "How it's
 * calculated" one click away. Like every answer card, what it shows is what
 * the data says now, never the assistant's reply.
 */

const queue = createQueryQueue(4);
/**
 * Recent results per runner. A chat answer, a saved tile and an editor
 * preview can ask for the same dataset and operation through runners with
 * different permissions, so rows never cross from one runner to another.
 */
const perRunner = new WeakMap<object, RecentCache<AnswerRows>>();
function runnerCache(runner: object) {
  let cache = perRunner.get(runner);
  if (!cache) {
    cache = createRecentCache<AnswerRows>({ ttlMs: 5 * 60_000, max: 50 });
    perRunner.set(runner, cache);
  }
  return cache;
}
const NO_RUNNER = {};

const rowsOf = (result: readonly Row[] | AnswerRows): AnswerRows =>
  Array.isArray(result) ? { rows: result } : (result as AnswerRows);

export type EventAnalysisRequest = {
  /**
   * The host function that runs it, e.g. the source's `runEventOperation` or
   * `runEventTile`. Results are cached per runner. Undefined when this place
   * can't run funnels or retention.
   */
  readonly runner: object | undefined;
  /** Everything the rows depend on besides the runner: dataset, operation, saved tile. */
  readonly key: unknown;
  readonly run: (signal: AbortSignal) => Promise<readonly Row[] | AnswerRows>;
  readonly enabled?: boolean;
};

/** Runs one funnel or retention, queued and cached per runner like answer cards. */
export function useEventAnalysisData({ runner, key, run, enabled = true }: EventAnalysisRequest) {
  const { value, error, loading, retry } = useQueuedQuery({
    key: JSON.stringify(key),
    queue,
    cache: runnerCache(runner ?? NO_RUNNER),
    enabled: enabled && Boolean(runner),
    run: async (signal) => rowsOf(await run(signal)),
  });
  const requestId = value?.requestId ?? (error as { requestId?: unknown } | null)?.requestId;
  return {
    rows: value?.rows ?? null,
    error: !runner
      ? "Funnels and retention can't run here."
      : loading || value
        ? null
        : error instanceof Error
          ? error.message
          : "The query could not run.",
    requestId: typeof requestId === "string" ? requestId : undefined,
    loading: Boolean(runner) && loading,
    retry,
  };
}

export function EventAnswerCard({
  answer,
  actions,
  className,
}: {
  readonly answer: Answer & { readonly event: NonNullable<Answer["event"]> };
  /** Host actions in the header, e.g. the app's "Add to dashboard". */
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  const source = useAnswerSource();
  const [card, setCard] = useState<HTMLElement | null>(null);
  const visible = useNearViewport(card);
  const [view, setView] = useState<"chart" | "table">("chart");
  const { operation } = answer.event;
  const runEventOperation = source.runEventOperation;
  const { rows, error, requestId, loading, retry } = useEventAnalysisData({
    runner: runEventOperation,
    key: ["answer", answer.dataset, operation],
    run: (signal) => runEventOperation!(answer.dataset, operation, signal),
    enabled: visible,
  });
  const label = operation.kind === "funnel" ? "Funnel" : "Retention";
  return (
    <section
      ref={setCard}
      data-slot="answer-card"
      data-answer-kind={operation.kind}
      data-request-id={requestId}
      aria-label={`Answer: ${answer.title}`}
      aria-busy={loading || undefined}
      className={cn("hq-rise overflow-hidden rounded-xl border border-border bg-card", className)}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3.5 py-2.5">
        <h3 className="min-w-0 text-base font-semibold text-balance">{answer.title}</h3>
        <span className="ml-auto flex items-center gap-0.5">
          {rows?.length ? (
            <div
              role="group"
              aria-label="View"
              className="flex rounded-md border border-border/60 p-0.5"
            >
              {(["chart", "table"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={view === option}
                  onClick={() => setView(option)}
                  className={cn(
                    "rounded px-2 py-0.5 text-xs",
                    view === option ? "bg-muted text-foreground" : "text-muted-foreground",
                  )}
                >
                  {option === "chart" ? label : "Table"}
                </button>
              ))}
            </div>
          ) : null}
          {/* The host's actions (add to dashboard) in a "More actions" menu, as on every card. */}
          {actions ? (
            <AnswerMenu>
              <div data-slot="answer-actions" className="flex items-center gap-1">
                {actions}
              </div>
            </AnswerMenu>
          ) : null}
        </span>
      </header>
      <div data-slot="answer-body" className="bg-card px-3.5 py-3">
        {loading ? (
          <ChartSkeleton type={operation.kind === "funnel" ? "funnel" : "heatmap"} />
        ) : error || !rows ? (
          <QueryError message={error} requestId={requestId} onRetry={retry} height={220} />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-base text-muted-foreground">No rows matched.</p>
        ) : view === "table" ? (
          <AnswerTable rows={rows} caption={answer.title} />
        ) : (
          <EventAnalysisView operation={operation} rows={rows} title={answer.title} />
        )}
      </div>
      {source.showQuery === false ? null : (
        <details className="group border-t border-border/60 px-3.5 py-2 text-base text-muted-foreground">
          <summary className="cursor-pointer select-none hover:text-foreground">
            How it&apos;s calculated
          </summary>
          <ul className="mt-1.5 space-y-0.5 pb-1">
            {describeEventOperation(operation).map((line) => (
              <li key={line}>{line}</li>
            ))}
            {source.queryNote ? <li>{source.queryNote}</li> : null}
            {requestId && !error ? (
              <li>
                <RequestId id={requestId} />
              </li>
            ) : null}
          </ul>
        </details>
      )}
    </section>
  );
}

/** True when an answer is a funnel or retention rather than a dataset query. */
export function isEventAnswer(
  answer: Answer,
): answer is Answer & { readonly event: NonNullable<Answer["event"]> } {
  return Boolean(answer.event);
}
