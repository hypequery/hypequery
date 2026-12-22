import { describe, expect, it } from "vitest";
import {
  fallbackOutcomeCategory,
  httpStatusForOutcome,
  outcomeCategoryForStatus,
  REQUEST_LOG_OUTCOME_CATEGORIES,
} from "./outcome";

describe("request-log outcome categories", () => {
  it.each([
    [200, "success"],
    [401, "unauthenticated"],
    [403, "forbidden"],
    [404, "not-found"],
    [409, "stale-activation"],
    [413, "budget-exceeded"],
    [429, "gateway-capacity"],
    [499, "cancelled"],
    [501, "unsupported-capability"],
    [503, "executor-unavailable"],
  ] as const)("reads HTTP %i back as %s", (status, category) => {
    expect(outcomeCategoryForStatus(status)).toBe(category);
  });

  it.each([400, 500, 502, 504, 422])(
    "doesn't guess at HTTP %i, which several outcomes (or none) share",
    (status) => {
      expect(outcomeCategoryForStatus(status)).toBeUndefined();
      expect(fallbackOutcomeCategory(status)).toBe("unexpected-internal-failure");
    },
  );

  it("reads every unambiguous status back as the category it came from", () => {
    for (const category of REQUEST_LOG_OUTCOME_CATEGORIES) {
      const inverse = outcomeCategoryForStatus(httpStatusForOutcome(category));
      if (inverse !== undefined) expect(inverse).toBe(category);
    }
  });
});
