"use client";
import type { ReactNode } from "react";
import { RiCheckLine as Check } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { QuestionAnswer } from "@/lib/chat/questions";
import { cn } from "@/lib/utils";
import { chooseOption, isAnswered, tagsOf, type StepperQuestion } from "./question-answers";

function OptionButton({
  question,
  option,
  on,
  disabled,
  onChoose,
}: {
  question: StepperQuestion;
  option: StepperQuestion["options"][number];
  on: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const tags = tagsOf(question, option.label);
  return (
    <Button
      size="default"
      type="button"
      variant="ghost"
      role={question.multiSelect ? "checkbox" : "radio"}
      aria-checked={on}
      disabled={disabled}
      onClick={onChoose}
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
        <span className="block">{option.label}</span>
        {/* Tags get their own line, so a long label doesn't push them into a wrap. */}
        {tags.length ? (
          <span className="flex flex-wrap text-sm text-muted-foreground">
            {tags.map((tag, i) => (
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
        {option.description ? (
          <span className="block text-sm text-muted-foreground">{option.description}</span>
        ) : null}
      </span>
    </Button>
  );
}

/** One question: its options, a free-text answer, and Back, Skip and Next. */
export function QuestionStep({
  question,
  answer,
  single,
  busy,
  submitting,
  nextLabel,
  skipLabel,
  acceptAll,
  onChange,
  onBack,
  onSkip,
  onNext,
}: {
  question: StepperQuestion;
  answer: QuestionAnswer;
  /** The only question: Next submits it. */
  single: boolean;
  busy: boolean;
  /** Its own Next is submitting. */
  submitting: boolean;
  nextLabel: string;
  skipLabel: string;
  acceptAll: ReactNode;
  /** Choosing only selects: the member moves on with Next, so a choice can be read and changed. */
  onChange: (change: Partial<QuestionAnswer>) => void;
  onBack?: () => void;
  onSkip: () => void;
  onNext: () => void;
}) {
  const done = isAnswered(question, answer);
  return (
    <>
      <div className="space-y-1">
        <p className="font-medium">{question.question}</p>
        {question.detail ? <p className="text-muted-foreground">{question.detail}</p> : null}
        {question.extra}
      </div>
      <div className="space-y-1.5">
        {question.options.map((option) => (
          <OptionButton
            key={option.label}
            question={question}
            option={option}
            on={answer.selected.includes(option.label)}
            disabled={busy}
            onChoose={() => onChange(chooseOption(question, answer, option.label))}
          />
        ))}
        {question.multiSelect && question.noneLabel ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            // Stays focusable once nothing is ticked; pressed says so to screen readers.
            aria-pressed={!answer.selected.length}
            disabled={busy}
            onClick={() => onChange({ selected: [] })}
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
            onChange({
              other: event.target.value,
              ...(question.multiSelect ? {} : { selected: [] }),
            })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              // Alone, this submits: only an answer, as with the button.
              if (!single || done) onNext();
            }
          }}
        />
      </div>
      <div className="flex items-center gap-2">
        {onBack ? (
          <Button type="button" size="sm" variant="ghost" onClick={onBack}>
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
          onClick={onSkip}
        >
          {skipLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          loading={submitting}
          disabled={busy || !done}
          onClick={onNext}
        >
          {nextLabel}
        </Button>
      </div>
    </>
  );
}
