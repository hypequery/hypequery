import { describe, expect, it } from "vitest";
import type { MeasureConfidence } from "../checks/measure-confidence";
import {
  CHANGE_IT,
  CHECK_AGAIN,
  checkAgain,
  LOOKS_RIGHT,
  looksRight,
  reviewQueueMessage,
} from "./measure-review";

const item = (measure: string): MeasureConfidence => ({
  dataset: "customers",
  measure,
  level: "review-suggested",
  reasons: [`${measure} was flagged.`],
});
const items = [item("churned"), item("active"), item("paid"), item("trials")];
const answers = [
  { id: "customers.churned", selected: [LOOKS_RIGHT] },
  { id: "customers.active", selected: [CHANGE_IT] },
  { id: "customers.paid", selected: [], other: "Should exclude refunds" },
  { id: "customers.trials", selected: [], skipped: true },
];

describe("review queue answers", () => {
  it("confirms only the measures that look right", () => {
    expect(looksRight(items, answers).map((entry) => entry.measure)).toEqual(["churned"]);
  });

  it("sends Change it and typed answers to the assistant as one request", () => {
    const request = reviewQueueMessage(items, answers)!;
    expect(request.displayText).toBe("active: Change it · paid: asked the assistant");
    const lines = request.message.split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "From reviewing the measures that need a look:",
      "- Change customers.active. The checks flagged it: active was flagged.",
      "- About the measure customers.paid: Should exclude refunds (the checks flagged it: paid was flagged.)",
    ]);
    // "Change it" doesn't say what to: the assistant asks, as choices, before editing.
    expect(lines[3]).toContain("Call ask_user once, with one question per measure");
    expect(lines[3]).toContain("Don't edit them until I answer.");
    expect(reviewQueueMessage(items, answers.slice(0, 1))).toBeNull();
  });

  it("runs the checks again for Check again, without asking the assistant", () => {
    const retry = [{ id: "customers.active", selected: [CHECK_AGAIN] }];
    expect(checkAgain(retry)).toBe(true);
    expect(reviewQueueMessage(items, retry)).toBeNull();
    expect(looksRight(items, retry)).toEqual([]);
    expect(checkAgain(answers)).toBe(false);
  });
});
