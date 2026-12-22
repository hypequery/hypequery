import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";

/** A choice the assistant offers. The recommended one is pre-selected. */
const option = z
  .object({
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().max(300).optional(),
  })
  .strict();

export const askedQuestionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    /** A chip label of a word or two: "Invoices", "Currency". */
    header: z.string().trim().min(1).max(24),
    question: z.string().trim().min(1).max(300),
    /** Why it matters, in a sentence. */
    detail: z.string().trim().max(400).optional(),
    options: z.array(option).min(2).max(6),
    multiSelect: z.boolean().optional(),
    recommended: z.string().trim().max(80).optional(),
  })
  .strict();
export const askUserInputSchema = z
  .object({ questions: z.array(askedQuestionSchema).min(1).max(6) })
  .strict()
  .refine(
    (value) =>
      new Set(value.questions.map((question) => question.id)).size === value.questions.length,
    "Question ids must be unique.",
  );
export type AskedQuestion = z.infer<typeof askedQuestionSchema>;

/** What the member chose for one question. `skipped` leaves it to the assistant's default. */
export type QuestionAnswer = {
  readonly id: string;
  readonly selected: readonly string[];
  readonly other?: string;
  readonly skipped?: boolean;
};

/** What the member chose, with their own answer last; empty when skipped. */
export function chosenOf(answer?: QuestionAnswer): string[] {
  if (!answer || answer.skipped) return [];
  const other = answer.other?.trim();
  return [...answer.selected, ...(other ? [other] : [])];
}

export const ASK_USER_TOOL: Anthropic.Tool = {
  name: "ask_user",
  description:
    "Ask the user for decisions you can't make from the data. Put related questions (the same kind of choice) in one call and unrelated ones in separate calls. They see one question at a time with the options as choices, can pick, type their own answer or skip, review their answers, and the answers arrive as their next message. Use this instead of listing questions in your reply. Ask only what changes a number or who can see it, and stop after calling it.",
  input_schema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 6,
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "Short id: lowercase letters, digits, _ or -." },
            header: {
              type: "string",
              description: "One or two words for a chip, e.g. 'Currency'.",
            },
            question: {
              type: "string",
              description: "The question, in the user's business terms.",
            },
            detail: {
              type: "string",
              description: "Why it matters, in one sentence. Optional.",
            },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 6,
              items: {
                type: "object",
                properties: {
                  label: { type: "string" },
                  description: { type: "string" },
                },
                required: ["label"],
                additionalProperties: false,
              },
            },
            multiSelect: { type: "boolean", description: "Allow more than one option." },
            recommended: {
              type: "string",
              description: "The label of the option you suggest, if you have a sensible default.",
            },
          },
          required: ["id", "header", "question", "options"],
          additionalProperties: false,
        },
      },
    },
    required: ["questions"],
    additionalProperties: false,
  },
};

/** How the member's answers read to the model: each question with its answer. */
export function answersMessage(
  questions: readonly AskedQuestion[],
  answers: readonly QuestionAnswer[],
): string {
  return [
    "My answers:",
    ...questions.map((question) => {
      const chosen = chosenOf(answers.find((item) => item.id === question.id));
      return `- ${question.question} ${
        !chosen.length
          ? "Skipped: use your suggested default and note it as an assumption."
          : chosen.join("; ")
      }`;
    }),
  ].join("\n");
}

/** The short version shown as the member's message. */
export function answersSummary(
  questions: readonly AskedQuestion[],
  answers: readonly QuestionAnswer[],
): string {
  return questions
    .map((question) => {
      const chosen = chosenOf(answers.find((item) => item.id === question.id));
      return `${question.header}: ${chosen.length ? chosen.join(", ") : "skipped"}`;
    })
    .join("\n");
}
