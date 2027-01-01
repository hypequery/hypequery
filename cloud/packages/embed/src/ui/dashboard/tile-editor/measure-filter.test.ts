import { describe, expect, it } from "vitest";
import type { TileFilter } from "../lib/document";
import { withMeasureFilter, withoutMeasure, withoutMeasureFilter } from "./measure-filter";
import { withPickedSort } from "./picked-sort";
import { draftOf, draftQuery, type TileDraft } from "./tile-draft";

const where = [
  {
    kind: "comparison",
    operator: "eq",
    left: { kind: "reference", name: "region" },
    right: { kind: "literal", value: "EMEA" },
  },
] as unknown as TileFilter[];

const draft: TileDraft = {
  ...draftOf(undefined, "orders"),
  measures: ["revenue", "orders"],
  calculations: [
    { name: "revenue_running", window: { measure: "revenue", cumulative: true } },
    { name: "change", compare: { to: "previousPeriod", measures: ["orders"] } },
    { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
  ] as unknown as TileDraft["calculations"],
  orderBy: [{ field: "revenue", direction: "desc" }],
  having: [{ measure: "revenue", operator: "gt", value: 10 }] as unknown as TileDraft["having"],
  chart: { labels: { revenue: "Sales" }, rightAxis: ["revenue"] },
};

describe("a measure's own filter", () => {
  const filtered = withMeasureFilter(draft, "revenue", "revenue_where_1", where);

  it("takes what was set on the measure with it, and leaves ratios on the measure", () => {
    expect(filtered.measures).toEqual(["orders"]);
    expect(filtered.filtered).toEqual([{ name: "revenue_where_1", measure: "revenue", where }]);
    expect(filtered.calculations).toEqual([
      { name: "revenue_running", window: { measure: "revenue_where_1", cumulative: true } },
      draft.calculations[1],
      draft.calculations[2],
    ]);
    expect(filtered.orderBy[0]?.field).toBe("revenue_where_1");
    expect(filtered.having[0]?.measure).toBe("revenue_where_1");
    expect(filtered.chart).toEqual({
      labels: { revenue_where_1: "Sales" },
      rightAxis: ["revenue_where_1"],
    });
  });

  it("keeps its sort and conditions while no condition of its own is picked", () => {
    const empty = withPickedSort(withMeasureFilter(draft, "revenue", "revenue_where_1", []));
    expect(empty.orderBy).toEqual([{ field: "revenue_where_1", direction: "desc" }]);
    // Until then the query reads the plain measure.
    expect(draftQuery(empty).orderBy).toEqual(draft.orderBy);
    expect(draftQuery(empty).having).toEqual(draft.having);
    const conditioned = { ...empty, filtered: [{ ...empty.filtered[0]!, where }] };
    expect(draftQuery(conditioned).orderBy?.[0]?.field).toBe("revenue_where_1");
  });

  it("comes off again, leaving the measure as it was", () => {
    expect(withoutMeasureFilter(filtered, "revenue_where_1")).toEqual({
      ...draft,
      measures: ["orders", "revenue"],
    });
    // Picked on its own as well, that one is what's left.
    const both = { ...filtered, measures: ["orders", "revenue"] };
    expect(withoutMeasureFilter(both, "revenue_where_1").measures).toEqual(["orders", "revenue"]);
  });

  it("goes with the measure's options when it is taken out", () => {
    expect(withoutMeasure(draft, "revenue").calculations).toEqual(draft.calculations.slice(1));
    expect(withoutMeasure(draft, "orders").calculations).toEqual([
      draft.calculations[0],
      draft.calculations[2],
    ]);
  });
});
