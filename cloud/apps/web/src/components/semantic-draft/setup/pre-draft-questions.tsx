"use client";
import { TurnReply } from "@hypequery/embed/internal/ui";
import { QuestionStepper } from "@/components/assistant/question-stepper";
import type { QuestionAnswer } from "@/lib/chat/questions";
import type { PreDraftQuestion } from "@/lib/semantic-draft/setup/pre-draft";

/**
 * Before the first draft: the joins to add, then the few
 * questions the data can't settle and that change a number, in one stepper
 * with the suggestions pre-selected and "Accept all suggested". The draft is
 * built from the answers.
 */
export function PreDraftQuestions({
  questions,
  disabled,
  onSubmit,
}: {
  questions: readonly PreDraftQuestion[];
  disabled?: boolean;
  onSubmit: (answers: QuestionAnswer[]) => void | Promise<void>;
}) {
  const joins = questions.some((question) => question.subject.kind === "joins");
  const others = questions.length - (joins ? 1 : 0);
  const things = `${others === 1 ? "one thing" : `${others} things`} the data can't settle that change${others === 1 ? "s" : ""} your numbers`;
  return (
    <TurnReply>
      <p>
        Before I draft:{" "}
        {joins
          ? others
            ? `the joins I'll add, and ${things}.`
            : "the joins I'll add."
          : `${things}.`}
      </p>
      <QuestionStepper
        key={questions.map((question) => question.id).join()}
        questions={questions}
        disabled={disabled}
        acceptAllLabel="Accept all suggested"
        submitLabel="Draft with these answers"
        onSubmit={onSubmit}
      />
    </TurnReply>
  );
}
