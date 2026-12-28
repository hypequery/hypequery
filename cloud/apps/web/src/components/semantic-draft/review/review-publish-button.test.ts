import { describe, expect, it } from "vitest";
import { hasChangesToReview } from "./review-publish-button";

const draft = { kind: "hypequery-deployment", version: 2, datasets: [] } as const;

describe("whether a draft has something to review", () => {
  it("has nothing once its model and documents match Production", () => {
    expect(hasChangesToReview({ draft, liveContract: draft, documentsChanged: false })).toBe(false);
  });

  it("counts a change to the documents alone", () => {
    expect(hasChangesToReview({ draft, liveContract: draft, documentsChanged: true })).toBe(true);
  });

  it("counts everything before the first publish", () => {
    expect(hasChangesToReview({ draft, liveContract: null })).toBe(true);
  });
});
