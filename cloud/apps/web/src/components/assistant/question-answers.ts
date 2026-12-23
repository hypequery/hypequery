import type { ReactNode } from "react";
import { chosenOf, type AskedQuestion, type QuestionAnswer } from "@/lib/chat/questions";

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

/** Every question's answer, by question id. */
export type Answers = Readonly<Record<string, QuestionAnswer>>;

const answersFrom = (
  questions: readonly StepperQuestion[],
  answer: (question: StepperQuestion) => QuestionAnswer,
): Answers => Object.fromEntries(questions.map((question) => [question.id, answer(question)]));

/** An option's tags, or "Suggested" on the recommended one. */
export const tagsOf = (question: StepperQuestion, label: string): readonly string[] =>
  question.tags?.[label] ?? (label === question.recommended ? ["Suggested"] : []);

export const hasSuggestion = (question: StepperQuestion) =>
  Boolean(question.recommended || question.suggested);

const suggestedAnswer = (question: StepperQuestion): QuestionAnswer => ({
  id: question.id,
  selected: question.suggested
    ? [...question.suggested]
    : question.recommended
      ? [question.recommended]
      : [],
});

export const skippedAnswer = (question: StepperQuestion): QuestionAnswer => ({
  id: question.id,
  selected: [],
  skipped: true,
});

/** Where the stepper starts: the suggested options selected, the rest open. */
export const initialAnswers = (questions: readonly StepperQuestion[]) =>
  answersFrom(questions, suggestedAnswer);

/** "Accept all suggested": questions without a suggestion are skipped, so their default stands. */
export const acceptedSuggestions = (questions: readonly StepperQuestion[]) =>
  answersFrom(questions, (question) =>
    hasSuggestion(question) ? suggestedAnswer(question) : skippedAnswer(question),
  );

/** Whether a question has been dealt with: chosen, typed, skipped, or "none" where that counts. */
export const isAnswered = (question: StepperQuestion, answer: QuestionAnswer) =>
  Boolean(answer.skipped || chosenOf(answer).length || question.noneLabel);

/** An answer as the review step reads it back. */
export const describeAnswer = (question: StepperQuestion, answer: QuestionAnswer) =>
  answer.skipped ? "Skipped" : chosenOf(answer).join(", ") || question.noneLabel || "Not answered";

/** The selection after choosing `label`: added or removed with multi-select, else the only one. */
export const chooseOption = (
  question: StepperQuestion,
  answer: QuestionAnswer,
  label: string,
): Partial<QuestionAnswer> => {
  if (!question.multiSelect) return { selected: [label], other: undefined };
  return {
    selected: answer.selected.includes(label)
      ? answer.selected.filter((item) => item !== label)
      : [...answer.selected, label],
  };
};
