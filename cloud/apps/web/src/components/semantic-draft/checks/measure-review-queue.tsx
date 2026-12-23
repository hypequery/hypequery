"use client";
import { HeldReason } from "@/components/semantic-draft/checks/held-reason";
import { ErrorNotice } from "@/components/ui/error-notice";
import { retryableReason } from "@/lib/semantic-draft/checks/held-reasons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { QuestionStepper, type StepperQuestion } from "@/components/assistant/question-stepper";
import type { DraftWorkingCopy } from "@/components/semantic-draft/use-draft-working-copy";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import { sendToChat } from "@/lib/semantic-draft/client/chat-events";
import { needsALook, type MeasureConfidence } from "@/lib/semantic-draft/checks/measure-confidence";
import {
  CHANGE_IT,
  CHECK_AGAIN,
  checkAgain,
  LOOKS_RIGHT,
  looksRight,
  questionId,
  reviewQueueMessage,
} from "@/lib/semantic-draft/client/measure-review";
import type { Draft } from "@/lib/semantic-draft/draft-state";
import { ConfidenceBadge } from "./confidence-badge";
import { confirmMeasures } from "./confirm-measures";
import { MeasureComputes, measureRowOf } from "./measure-summary";

/** One measure as a question: what it computes, why it's flagged, and what to do. */
export function reviewQuestion(
  item: MeasureConfidence,
  draft: Draft,
  /** Another measure in the queue has the same name: say which dataset. */
  repeated = false,
): StepperQuestion {
  const row = measureRowOf(draft, item.dataset, item.measure);
  const label = row?.label ?? item.measure;
  return {
    id: questionId(item),
    header: repeated ? `${label} · ${item.dataset}` : label,
    question: label,
    options: [
      // A failed check or an unresolved finding can't be confirmed away: change it or ask.
      ...(item.confirmable === false
        ? []
        : [
            {
              label: LOOKS_RIGHT,
              description: "Publish it as it is. Your confirmation is recorded with it.",
            },
          ]),
      // A check that didn't finish isn't a verdict on the measure: run it again first.
      ...(item.reasons.some(retryableReason)
        ? [
            {
              label: CHECK_AGAIN,
              description: "Run the checks again; one didn't finish last time.",
            },
          ]
        : []),
      { label: CHANGE_IT, description: "The assistant asks what it should count, then edits it." },
    ],
    otherLabel: "Ask the assistant…",
    extra: (
      <div className="space-y-2">
        <p className="text-base text-muted-foreground">{item.dataset}</p>
        {row ? <MeasureComputes row={row} /> : null}
        <div className="flex items-start gap-2">
          <ConfidenceBadge level={item.level} />
          <ul className="space-y-0.5 text-base text-muted-foreground">
            {item.reasons.map((reason) => (
              <li key={reason}>
                <HeldReason text={reason} />
              </li>
            ))}
          </ul>
        </div>
      </div>
    ),
  };
}

/** Each measure as a question, naming the dataset where two share a name. */
export function reviewQuestions(queue: readonly MeasureConfidence[], draft: Draft) {
  const labels = queue.map(
    (item) => measureRowOf(draft, item.dataset, item.measure)?.label ?? item.measure,
  );
  return queue.map((item, index) =>
    reviewQuestion(
      item,
      draft,
      labels.indexOf(labels[index]!) !== labels.lastIndexOf(labels[index]!),
    ),
  );
}

export type MeasureReview = {
  /** Unreviewed measures below High. */
  readonly count: number;
  readonly open: boolean;
  readonly start: () => void;
  /** The steps, one measure at a time, and any error; empty until started. */
  readonly panel: ReactNode;
  /** How many could be confirmed in one go: not those a check found wrong. */
  readonly confirmable: number;
  /** "Looks right" for every confirmable measure at once; the rest stay to review. */
  readonly confirmAll: () => Promise<void>;
  readonly confirming: boolean;
};

/**
 * C2, inside the card where setup ends: one measure at a time. "Looks right"
 * confirms it for publishing and marks it reviewed until it changes; "Change
 * it" and typed answers go to the assistant as one request.
 */
export function useMeasureReview({
  model,
  disabled,
  refresh,
  enabled,
  inline = false,
  only,
}: {
  model: DraftWorkingCopy;
  disabled?: boolean;
  /** Changes when the levels may have: a new revision, or checks that finished. */
  refresh: string;
  /** Off while something else is still being asked. */
  enabled: boolean;
  /** Show the steps without waiting for "Review them", as their own step in the chat. */
  inline?: boolean;
  /** Review only these measures, when the card around it lists a subset. */
  only?: readonly { readonly dataset: string; readonly measure: string }[];
}): MeasureReview {
  const state = model.state!;
  const draftId = state.deploymentDraftId;
  const latest = useRef(model);
  useEffect(() => {
    latest.current = model;
  });
  // The previous levels stay shown while newer ones load.
  const [measures, setMeasures] = useState<MeasureConfidence[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [generation, setGeneration] = useState(0);
  const key = `${draftId}:${refresh}:${generation}`;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void draftFetch(draftId, "/api/semantic-draft/measure-confidence", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await errorOf(response, "Could not review measures."));
        const body = (await response.json()) as { measures: MeasureConfidence[] };
        if (controller.signal.aborted) return;
        setMeasures(body.measures);
        setError(null);
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : "Could not review measures.");
      });
    return () => controller.abort();
  }, [draftId, key, enabled]);

  const queue = enabled
    ? needsALook(measures).filter(
        (item) =>
          !only ||
          only.some((held) => held.dataset === item.dataset && held.measure === item.measure),
      )
    : [];
  const shown = (open || inline) && queue.length > 0;
  const confirmable = queue.filter((item) => item.confirmable !== false);
  const confirmAll = async () => {
    setConfirming(true);
    setError(null);
    try {
      await confirmMeasures(draftId, confirmable, "Could not confirm these measures.");
      setOpen(false);
      await latest.current.reload();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not confirm these measures.");
    } finally {
      setConfirming(false);
      setGeneration((value) => value + 1);
    }
  };
  const alert = error ? <ErrorNotice message={error} /> : null;
  return {
    count: queue.length,
    confirmable: confirmable.length,
    confirmAll,
    confirming,
    open: shown,
    start: () => setOpen(true),
    panel: shown ? (
      <>
        <QuestionStepper
          // A changed queue starts again from the first.
          key={queue.map(questionId).join()}
          questions={reviewQuestions(queue, state.draft)}
          disabled={disabled}
          submitLabel="Apply choices"
          onSubmit={async (answers) => {
            setError(null);
            try {
              await confirmMeasures(
                draftId,
                looksRight(queue, answers),
                "Could not confirm these measures.",
              );
              const request = reviewQueueMessage(queue, answers);
              if (request) sendToChat(request);
              setOpen(false);
              await latest.current.reload();
              if (checkAgain(answers)) await latest.current.runChecks({ fresh: true });
            } catch (failure) {
              setError(
                failure instanceof Error ? failure.message : "Could not confirm these measures.",
              );
            } finally {
              setGeneration((value) => value + 1);
            }
          }}
        />
        {alert}
      </>
    ) : (
      alert
    ),
  };
}
