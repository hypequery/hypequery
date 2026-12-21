"use client";
import { useState } from "react";
import type { ReactNode } from "react";
import {
  RiArrowDownSLine as Chevron,
  RiCheckLine as Check,
  RiLoader4Line as Spinner,
  RiCloseCircleLine as CircleX,
} from "@remixicon/react";
import { describeQuery } from "./describe-query";
import { useAnswerReadings, useDatasetNote } from "./answer-source";
import { RequestId } from "./query-error";
import type { QueryFailure } from "../protocol";
import type { TurnAnswer, TurnStep } from "./types";
import { cn } from "./utils";

/** The gateway's semantic failure categories, in a few words each. */
const FAILURE_CATEGORIES: Readonly<Record<string, string>> = {
  "configuration-invalid": "Configuration problem",
  "not-found": "Not found",
  unauthenticated: "Not signed in",
  forbidden: "Not allowed",
  "tenant-required": "Needs a customer",
  "input-invalid": "Invalid query",
  "budget-exceeded": "Over the query budget",
  cancelled: "Cancelled",
  "stale-activation": "Release changed",
  "unsupported-capability": "Not supported",
  "executor-unavailable": "Query service unavailable",
  "executor-failed": "Query failed",
  "output-invalid": "Invalid result",
};

/**
 * A failed query's category and code on one line, e.g. "Invalid query ·
 * HQ_FIELD_UNKNOWN"; a category this build doesn't know shows as sent.
 * Null when the gateway said neither.
 */
export function failureSummary(failure: QueryFailure): string | null {
  const category = failure.category
    ? (FAILURE_CATEGORIES[failure.category] ?? failure.category)
    : undefined;
  const parts = [category, failure.code].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** Why a query step failed: its category and code, and the request to look up. */
function StepFailureDetails({ failure }: { failure: QueryFailure }) {
  const summary = failureSummary(failure);
  if (!summary && !failure.requestId) return null;
  return (
    <ul
      data-slot="step-failure"
      className="mt-1 ml-1.5 space-y-0.5 border-l border-border pl-3 text-sm"
    >
      {summary ? <li>{summary}</li> : null}
      {failure.requestId ? (
        <li>
          <RequestId id={failure.requestId} />
        </li>
      ) : null}
    </ul>
  );
}

/** A query step's details: its dataset, how it's calculated, how the dataset reads rows. */
function AnswerStepDetails({ answer }: { answer: TurnAnswer }) {
  const note = useDatasetNote(answer.dataset);
  // The host's trace (the app); the embed has none, so its steps are unchanged.
  const openTrace = useAnswerReadings()?.openTrace;
  return (
    <ul className="mt-1.5 space-y-0.5 border-l border-border pl-3 ml-1.5 text-sm">
      <li>
        Dataset: <span className="font-mono">{answer.dataset}</span>
      </li>
      {describeQuery(answer.query).map((line) => (
        <li key={line}>{line}</li>
      ))}
      {note ? <li data-slot="dataset-note">{note}</li> : null}
      {openTrace ? (
        <li>
          <button
            type="button"
            data-slot="step-trace"
            className="text-accent hover:underline"
            onClick={() => openTrace(answer.answerId)}
          >
            Trace ›
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/**
 * What the assistant did this turn, one line per tool call. A query step
 * expands to show how its answer was calculated, in business words.
 */
export function TurnSteps({
  steps,
  answers = [],
  activity = null,
}: {
  steps: readonly TurnStep[];
  answers?: readonly TurnAnswer[];
  /** What the assistant is doing now, as the next line with a spinner. */
  activity?: string | null;
}) {
  if (!steps.length && !activity) return null;
  const activityOnly = steps.length === 0 && activity !== null;
  const icon = (ok: boolean) =>
    ok ? (
      <Check aria-hidden className="size-3.5 shrink-0 text-success" />
    ) : (
      <CircleX aria-hidden className="size-3.5 shrink-0 text-draft" />
    );
  return (
    <ul
      data-slot="turn-steps"
      className={cn(
        "hq-rise flex flex-col gap-1 text-sm text-muted-foreground",
        !activityOnly && "rounded-[10px] border border-border bg-card px-3 py-2.5",
      )}
    >
      {steps.map((step, index) => {
        const answer = step.answerId
          ? answers.find((candidate) => candidate.answerId === step.answerId)
          : undefined;
        if (step.failure)
          return (
            <li key={index} className="hq-rise">
              <div className="flex items-center gap-2">
                {icon(step.ok)}
                <span className="min-w-0 break-words">{step.label}</span>
              </div>
              <StepFailureDetails failure={step.failure} />
            </li>
          );
        if (!answer)
          return (
            <li key={index} className="hq-rise flex items-center gap-2">
              {icon(step.ok)}
              <span className="min-w-0 break-words">{step.label}</span>
            </li>
          );
        return (
          <li key={index} className="hq-rise">
            <details className="group/step">
              <summary className="flex cursor-pointer list-none items-center gap-2 hover:text-foreground [&::-webkit-details-marker]:hidden">
                {icon(step.ok)}
                <span className="min-w-0 break-words">{step.label}</span>
                <Chevron
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform group-open/step:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <AnswerStepDetails answer={answer} />
            </details>
          </li>
        );
      })}
      {activity ? (
        <li role="status" className="hq-rise flex items-center gap-2">
          <Spinner
            aria-hidden
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          />
          <span className="hq-shimmer">{activity}…</span>
        </li>
      ) : null}
    </ul>
  );
}

/**
 * A turn's steps in the conversation. While it works, only what it's doing
 * now: the activity line, else its latest step. Once done, every step sits
 * behind "Show all N steps", so the replies and answers lead.
 */
export function TurnStepTrail({
  steps,
  answers,
  live,
  activity,
  renderActivity,
}: {
  steps: readonly TurnStep[];
  answers: readonly TurnAnswer[];
  live: boolean;
  activity: string | null;
  renderActivity?: (label: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  if (live)
    return activity ? (
      renderActivity ? (
        renderActivity(activity)
      ) : (
        <TurnSteps steps={[]} activity={activity} />
      )
    ) : (
      <TurnSteps steps={steps.slice(-1)} answers={answers} />
    );
  return (
    <details
      data-slot="turn-step-trail"
      className="group/trail text-sm text-muted-foreground"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-foreground [&::-webkit-details-marker]:hidden">
        {steps.length === 1 ? "Show 1 step" : `Show all ${steps.length} steps`}
        <Chevron
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open/trail:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      {/* Mounted when opened, so the steps' entrance plays where it's seen. */}
      {open ? (
        <div className="mt-2">
          <TurnSteps steps={steps} answers={answers} />
        </div>
      ) : null}
    </details>
  );
}
