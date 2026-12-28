import { describe, expect, it } from "vitest";
import type { MeasureConfidence } from "@/lib/semantic-draft/checks/measure-confidence";
import { CHANGE_IT, CHECK_AGAIN, LOOKS_RIGHT } from "@/lib/semantic-draft/client/measure-review";
import { reviewQuestion } from "./measure-review-queue";

const draft = { datasets: [] } as never;
const measure = (reasons: string[], confirmable?: boolean): MeasureConfidence => ({
  dataset: "events",
  measure: "tracked_revenue",
  level: "review-suggested",
  reasons,
  ...(confirmable === undefined ? {} : { confirmable }),
});
const choices = (item: MeasureConfidence) =>
  reviewQuestion(item, draft).options.map((option) => option.label);

describe("review choices", () => {
  it("offers Check again for a check that didn't finish, alongside Change it", () => {
    expect(choices(measure(["Unexpected check result", "Too much data to check"], false))).toEqual([
      CHECK_AGAIN,
      CHANGE_IT,
    ]);
  });
  it("offers Looks right when only confirmation is missing", () => {
    expect(choices(measure(["Too much data to check"], true))).toEqual([LOOKS_RIGHT, CHANGE_IT]);
  });
  it("offers only Change it when a check found a real difference", () => {
    expect(choices(measure(["Two calculations disagree"], false))).toEqual([CHANGE_IT]);
  });
});
