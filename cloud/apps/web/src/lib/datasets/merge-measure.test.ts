import { describe, expect, it } from "vitest";

import { mergeDefinition, mergeNote, mergeTypeLabel } from "./merge-measure";

describe("merge measures", () => {
  it("name what the stored states count, by state function family", () => {
    expect(
      ["uniq", "uniqExact", "uniqCombined64", "sum", "count", "avg", "argMax", "quantiles"].map(
        mergeTypeLabel,
      ),
    ).toEqual([
      "Unique count (merged)",
      "Unique count (merged)",
      "Unique count (merged)",
      "Sum (merged)",
      "Count (merged)",
      "Average (merged)",
      "Arg max (merged)",
      "Percentile (merged)",
    ]);
    expect(mergeTypeLabel("groupBitmap")).toBe("Merged groupBitmap");
    expect(mergeTypeLabel(undefined)).toBe("Merged");
  });

  it("show the SQL that combines the states", () => {
    expect(mergeDefinition("users", "uniq")).toBe("uniqMerge(users)");
    expect(mergeDefinition("users", undefined)).toBe("merge(users)");
  });

  it("explain why combining states keeps longer periods right", () => {
    expect(mergeNote("uniq")).toBe(
      "Combines stored states, so a longer period counts each value once.",
    );
    expect(mergeNote("sum")).toBe(
      "Combines stored states, so totals over longer periods stay correct.",
    );
  });
});
