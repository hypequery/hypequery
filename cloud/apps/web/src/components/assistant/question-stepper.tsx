"use client";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { RiCheckLine as Check } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import type { QuestionAnswer } from "@/lib/chat/questions";
import { cn } from "@/lib/utils";
import {
  acceptedSuggestions,
  describeAnswer,
  hasSuggestion,
  initialAnswers,
  isAnswered,
  skippedAnswer,
  type Answers,
  type StepperQuestion,
} from "./question-answers";
import { QuestionStep } from "./question-step";

export type { StepperQuestion };

/** Arrow keys move the caret there, not the stepper. */
const isTextField = (target: EventTarget) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/**
 * Questions one at a time, sliding sideways, with a chip per question that
 * records each decision and a review step before submitting. Shared by the
 * assistant's questions, setup and the decisions before publishing.
 */
export function QuestionStepper({
  questions,
  onSubmit,
  submitLabel = "Submit answers",
  skipLabel = "Skip",
  disabled = false,
  tell,
  acceptAllLabel,
}: {
  questions: readonly StepperQuestion[];
  /** Offers one click that submits every question's suggested option, e.g. "Accept all suggested". */
  acceptAllLabel?: string;
  /** Under each question, e.g. "Tell the assistant…" instead of answering it. */
  tell?: (question: StepperQuestion) => ReactNode;
  onSubmit: (answers: QuestionAnswer[]) => void | Promise<void>;
  submitLabel?: string;
  skipLabel?: string;
  disabled?: boolean;
}) {
  const [answers, setAnswers] = useState<Answers>(() => initialAnswers(questions));
  const [index, setIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const review = questions.length;
  // A single question needs no chips or review: answering it submits.
  const single = questions.length === 1;
  const last = single ? 0 : review;
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));
  const set = (id: string, change: Partial<QuestionAnswer>) =>
    setAnswers((current) => ({
      ...current,
      [id]: { ...current[id]!, skipped: false, ...change },
    }));
  const onKeyDown = (event: KeyboardEvent) => {
    if (isTextField(event.target)) return;
    if (event.key === "ArrowRight") go(index + 1);
    if (event.key === "ArrowLeft") go(index - 1);
  };
  const busy = disabled || submitting;
  const submit = async (final: Answers = answers) => {
    setSubmitting(true);
    try {
      await onSubmit(questions.map((question) => final[question.id]!));
    } finally {
      setSubmitting(false);
    }
  };

  // Bottom left of each step, away from Skip and Next on the right.
  const acceptAll =
    acceptAllLabel && questions.some(hasSuggestion) ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        loading={submitting}
        onClick={() => void submit(acceptedSuggestions(questions))}
      >
        {acceptAllLabel}
      </Button>
    ) : null;

  return (
    <section
      aria-label="Questions"
      onKeyDown={onKeyDown}
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-base"
    >
      {single ? null : (
        <div role="tablist" aria-label="Questions" className="flex flex-wrap gap-1.5">
          {[...questions, null].map((question, at) => {
            const done = question ? isAnswered(question, answers[question.id]!) : false;
            return (
              <Button
                key={question?.id ?? "review"}
                type="button"
                variant="ghost"
                size="sm"
                role="tab"
                aria-selected={at === index}
                disabled={busy}
                onClick={() => go(at)}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-base transition-colors",
                  at === index
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {done ? <Check aria-hidden className="size-3.5 text-success" /> : null}
                {question ? question.header : "Review"}
              </Button>
            );
          })}
        </div>
      )}

      <div className="overflow-hidden">
        <div
          // Steps sit side by side; only the shown one takes height, so a short step isn't padded
          // to the tallest.
          className="flex items-start transition-transform duration-200 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(-${index * 100}%)` }}
        >
          {questions.map((question, at) => {
            const answer = answers[question.id]!;
            return (
              <div
                key={question.id}
                role="group"
                aria-label={question.header}
                aria-hidden={at !== index}
                inert={at !== index}
                className={cn(
                  "w-full shrink-0 space-y-3 px-0.5",
                  at !== index && "max-h-0 overflow-hidden",
                )}
              >
                <QuestionStep
                  question={question}
                  answer={answer}
                  single={single}
                  busy={busy}
                  submitting={single && submitting}
                  nextLabel={single ? submitLabel : "Next"}
                  skipLabel={skipLabel}
                  acceptAll={acceptAll}
                  onChange={(change) => set(question.id, change)}
                  onBack={at > 0 ? () => go(at - 1) : undefined}
                  onSkip={() => {
                    const skipped = skippedAnswer(question);
                    set(question.id, skipped);
                    if (single) void submit({ ...answers, [question.id]: skipped });
                    else go(at + 1);
                  }}
                  onNext={() => (single ? void submit() : go(at + 1))}
                />
                {tell ? tell(question) : null}
              </div>
            );
          })}

          <div
            role="group"
            aria-label="Review"
            hidden={single}
            aria-hidden={index !== review}
            inert={index !== review}
            className={cn(
              "w-full shrink-0 space-y-3 px-0.5",
              index !== review && "max-h-0 overflow-hidden",
            )}
          >
            <p className="font-medium">Review your answers</p>
            <div className="space-y-0.5 rounded-lg border border-border p-1">
              {questions.map((question, at) => (
                <Button
                  size="default"
                  key={question.id}
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => go(at)}
                  className="flex h-auto w-full items-baseline justify-start gap-3 whitespace-normal px-3 py-2 text-left font-normal"
                >
                  <span className="w-28 shrink-0 text-base text-muted-foreground">
                    {question.header}
                  </span>
                  <span className="min-w-0">{describeAnswer(question, answers[question.id]!)}</span>
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => go(review - 1)}>
                Back
              </Button>
              <Button
                type="button"
                size="sm"
                className="ml-auto"
                loading={submitting}
                disabled={busy}
                onClick={() => void submit()}
              >
                {submitLabel}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
