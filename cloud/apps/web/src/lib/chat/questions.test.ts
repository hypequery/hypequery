import { describe, expect, it } from "vitest";
import { answersMessage, answersSummary, askUserInputSchema } from "./questions";

const questions = [
  {
    id: "currency",
    header: "Currency",
    question: "How should amounts be reported?",
    options: [{ label: "Per currency" }, { label: "Convert to EUR" }],
  },
  {
    id: "staff",
    header: "Staff",
    question: "Leave out internal users?",
    options: [{ label: "Yes" }, { label: "No" }],
  },
];

describe("ask_user questions", () => {
  it("validates the tool input", () => {
    expect(askUserInputSchema.safeParse({ questions }).success).toBe(true);
    expect(askUserInputSchema.safeParse({ questions: [questions[0], questions[0]] }).success).toBe(
      false,
    );
    expect(
      askUserInputSchema.safeParse({ questions: [{ ...questions[0], options: [{ label: "x" }] }] })
        .success,
    ).toBe(false);
  });
  it("tells the model each answer, and to use its default for skipped ones", () => {
    const answers = [
      { id: "currency", selected: ["Convert to EUR"] },
      { id: "staff", selected: [], skipped: true },
    ];
    expect(answersMessage(questions, answers)).toBe(
      [
        "My answers:",
        "- How should amounts be reported? Convert to EUR",
        "- Leave out internal users? Skipped: use your suggested default and note it as an assumption.",
      ].join("\n"),
    );
    expect(answersSummary(questions, answers)).toBe("Currency: Convert to EUR\nStaff: skipped");
  });
});
