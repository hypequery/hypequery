"use client";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { RiCheckLine as Check } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { chosenOf, type AskedQuestion, type QuestionAnswer } from "@/lib/chat/questions";
import { cn } from "@/lib/utils";

export type StepperQuestion = Pick<
  AskedQuestion,
  "id" | "header" | "question" | "detail" | "options" | "multiSelect" | "recommended"
> & {
  /** Evidence under the question, e.g. example rows; never sent anywhere. */
  readonly extra?: ReactNode;
  /** Placeholder for the free-text answer. */
  readonly otherLabel?: string;
  /** Multi-select: the options pre-selected and taken by "Accept all suggested". */
  readonly suggested?: readonly string[];
  /** Multi-select: a control that clears every option; choosing none is then an answer. */
  readonly noneLabel?: string;
  /** Short notes under an option's label, in place of "Suggested". */
  readonly tags?: Readonly<Record<string, readonly string[]>>;
};

/** An option's tags, or "Suggested" on the recommended one. */
const tagsOf = (question: StepperQuestion, label: string): readonly string[] =>
  question.tags?.[label] ?? (label === question.recommended ? ["Suggested"] : []);

const suggestedOf = (question: StepperQuestion) =>
  question.suggested ? [...question.suggested] : question.recommended ? [question.recommended] : [];

const initial = (questions: readonly StepperQuestion[]) =>
  Object.fromEntries(
    questions.map((question) => [
      question.id,
      { id: question.id, selected: suggestedOf(question) } as QuestionAnswer,
    ]),
  );
const initialSuggested = (questions: readonly StepperQuestion[]) =>
  Object.fromEntries(
    questions.map((question) => [
      question.id,
      (question.recommended || question.suggested
        ? { id: question.id, selected: suggestedOf(question) }
        : { id: question.id, selected: [], skipped: true }) as QuestionAnswer,
    ]),
  );
const answered = (question: StepperQuestion, answer?: QuestionAnswer) =>
  Boolean(answer?.skipped || chosenOf(answer).length || (answer && question.noneLabel));
const describe = (question: StepperQuestion, answer?: QuestionAnswer) =>
  !answer || answer.skipped
    ? "Skipped"
    : chosenOf(answer).join(", ") || question.noneLabel || "Not answered";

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
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>(() => initial(questions));
  const [index, setIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const review = questions.length;
  // A single question needs no chips or review: answering it submits.
  const single = questions.length === 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(review, next)));
  const set = (id: string, change: Partial<QuestionAnswer>) =>
    setAnswers((current) => ({
      ...current,
      [id]: { ...current[id]!, skipped: false, ...change },
    }));
  const choose = (question: StepperQuestion, label: string) => {
    const answer = answers[question.id]!;
    if (question.multiSelect)
      set(question.id, {
        selected: answer.selected.includes(label)
          ? answer.selected.filter((item) => item !== label)
          : [...answer.selected, label],
      });
    // Choosing only selects: the member moves on with Next, so a choice can be read and changed.
    else set(question.id, { selected: [label], other: undefined });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).tagName === "INPUT") return;
    if (event.key === "ArrowRight") go(index + 1);
    if (event.key === "ArrowLeft") go(index - 1);
  };
  const busy = disabled || submitting;
  const submit = async (final: Record<string, QuestionAnswer> = answers) => {
    setSubmitting(true);
    try {
      await onSubmit(questions.map((question) => final[question.id]!));
    } finally {
      setSubmitting(false);
    }
  };

  // Bottom left of each step, away from Skip and Next on the right.
  const acceptAll =
    acceptAllLabel && questions.some((question) => question.recommended || question.suggested) ? (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        loading={submitting}
        // Questions without a suggestion are skipped: their default stands.
        onClick={() => void submit(initialSuggested(questions))}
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
            const done = question ? answered(question, answers[question.id]) : false;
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
                <div className="space-y-1">
                  <p className="font-medium">{question.question}</p>
                  {question.detail ? (
                    <p className="text-muted-foreground">{question.detail}</p>
                  ) : null}
                  {question.extra}
                </div>
                <div className="space-y-1.5">
                  {question.options.map((item) => {
                    const on = answer.selected.includes(item.label);
                    return (
                      <Button
                        size="default"
                        key={item.label}
                        type="button"
                        variant="ghost"
                        role={question.multiSelect ? "checkbox" : "radio"}
                        aria-checked={on}
                        disabled={busy}
                        onClick={() => choose(question, item.label)}
                        className={cn(
                          "flex h-auto w-full items-start justify-start gap-2.5 whitespace-normal rounded-lg border px-3 py-2 text-left font-normal transition-colors",
                          on ? "border-accent bg-accent-soft" : "border-border hover:bg-bg-alt",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "mt-0.5 flex size-4 shrink-0 items-center justify-center border",
                            question.multiSelect ? "rounded" : "rounded-full",
                            on ? "border-accent bg-accent text-white" : "border-border",
                          )}
                        >
                          {on ? <Check className="size-3" /> : null}
                        </span>
                        <span className="min-w-0 space-y-0.5">
                          <span className="block">{item.label}</span>
                          {/* Tags get their own line, so a long label doesn't push them into a wrap. */}
                          {tagsOf(question, item.label).length ? (
                            <span className="flex flex-wrap text-sm text-muted-foreground">
                              {tagsOf(question, item.label).map((tag, i) => (
                                <span key={tag}>
                                  {i ? (
                                    <span aria-hidden className="mx-1.5">
                                      ·
                                    </span>
                                  ) : null}
                                  <span>{tag}</span>
                                </span>
                              ))}
                            </span>
                          ) : null}
                          {item.description ? (
                            <span className="block text-sm text-muted-foreground">
                              {item.description}
                            </span>
                          ) : null}
                        </span>
                      </Button>
                    );
                  })}
                  {question.multiSelect && question.noneLabel ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      // Stays focusable once nothing is ticked; pressed says so to screen readers.
                      aria-pressed={!answer.selected.length}
                      disabled={busy}
                      onClick={() => set(question.id, { selected: [] })}
                    >
                      {question.noneLabel}
                    </Button>
                  ) : null}
                  <Input
                    aria-label={`Other answer for ${question.header}`}
                    placeholder={question.otherLabel ?? "Something else…"}
                    disabled={busy}
                    value={answer.other ?? ""}
                    onChange={(event) =>
                      set(question.id, {
                        other: event.target.value,
                        ...(question.multiSelect ? {} : { selected: [] }),
                      })
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        if (single) void submit();
                        else go(at + 1);
                      }
                    }}
                  />
                </div>
                <div className="flex items-center gap-2">
                  {at > 0 ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => go(at - 1)}>
                      Back
                    </Button>
                  ) : null}
                  {acceptAll}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    // Skip sits with Next on the right; Accept all stays on the left.
                    className="ml-auto text-muted-foreground"
                    disabled={busy}
                    onClick={() => {
                      const skipped = { id: question.id, selected: [], skipped: true };
                      set(question.id, skipped);
                      if (single) void submit({ ...answers, [question.id]: skipped });
                      else go(at + 1);
                    }}
                  >
                    {skipLabel}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    loading={single && submitting}
                    disabled={busy || !answered(question, answer)}
                    onClick={() => (single ? void submit() : go(at + 1))}
                  >
                    {single ? submitLabel : "Next"}
                  </Button>
                </div>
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
                  <span className="min-w-0">{describe(question, answers[question.id])}</span>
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
