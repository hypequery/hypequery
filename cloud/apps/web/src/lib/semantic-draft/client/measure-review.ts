import { chosenOf, type QuestionAnswer } from "@/lib/chat/questions";
import { tellMessage } from "./chat-events";
import type { MeasureConfidence } from "../checks/measure-confidence";

/** The review queue's choices; anything typed instead goes to the assistant. */
export const LOOKS_RIGHT = "Looks right";
export const CHANGE_IT = "Change it";
/** Offered when a check didn't finish: the next run may settle it, so there's nothing to change yet. */
export const CHECK_AGAIN = "Check again";

/** A measure as the assistant reads a reference to it. */
export const measureSubject = (item: Pick<MeasureConfidence, "dataset" | "measure">) =>
  `the measure ${item.dataset}.${item.measure}`;

/** One question per measure, keyed by its qualified name. */
export const questionId = (item: Pick<MeasureConfidence, "dataset" | "measure">) =>
  `${item.dataset}.${item.measure}`;

/** The measures a member said look right: each is confirmed for publishing and marked reviewed. */
export function looksRight(
  items: readonly MeasureConfidence[],
  answers: readonly QuestionAnswer[],
): MeasureConfidence[] {
  return items.filter((item) => {
    const answer = answers.find((candidate) => candidate.id === questionId(item));
    return chosenOf(answer)[0] === LOOKS_RIGHT;
  });
}

/** "Change it" and typed answers, as one chat request and its short display text. */
export function reviewQueueMessage(
  items: readonly MeasureConfidence[],
  answers: readonly QuestionAnswer[],
) {
  const asked = items.flatMap((item) => {
    const answer = answers.find((candidate) => candidate.id === questionId(item));
    const [chosen] = chosenOf(answer);
    if (!chosen || chosen === LOOKS_RIGHT || chosen === CHECK_AGAIN) return [];
    const flagged = item.reasons.join(" ");
    const text =
      chosen === CHANGE_IT
        ? `Change ${item.dataset}.${item.measure}. The checks flagged it: ${flagged}`
        : `${tellMessage(measureSubject(item), chosen)} (the checks flagged it: ${flagged})`;
    return [{ item, text, label: chosen === CHANGE_IT ? CHANGE_IT : "asked the assistant" }];
  });
  if (!asked.length) return null;
  const changing = asked.some((entry) => entry.label === CHANGE_IT);
  return {
    message: [
      "From reviewing the measures that need a look:",
      ...asked.map((entry) => `- ${entry.text}`),
      // "Change it" says something is wrong, not what: ask before editing, as choices.
      ...(changing
        ? [
            "For the ones to change, I haven't said what they should count yet. Call ask_user once, with one question per measure: what it should count, two to four options in my terms drawn from its columns, filters and status values, your suggestion as recommended. Don't edit them until I answer.",
          ]
        : []),
    ].join("\n"),
    displayText: asked.map((entry) => `${entry.item.measure}: ${entry.label}`).join(" · "),
  };
}

/** Whether any measure's answer asks to run the checks again. */
export const checkAgain = (answers: readonly QuestionAnswer[]) =>
  answers.some((answer) => chosenOf(answer)[0] === CHECK_AGAIN);
