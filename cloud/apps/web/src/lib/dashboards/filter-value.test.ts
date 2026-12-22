import { describe, expect, it } from "vitest";
import {
  chipComplete,
  chipOf,
  chipValueText,
  filterOfChip,
  parseFilterValue,
  toggleValue,
  withOperator,
  type FilterChip,
} from "@hypequery/embed/internal/dashboard-lib/filter-value";

const region = { label: "Region", type: "string" as const };
const amount = { label: "Amount", type: "number" as const };

describe("shared filter values", () => {
  it("keeps commas in a single value and splits them for lists", () => {
    expect(parseFilterValue(region, "eq", " Acme, Inc. ")).toEqual({
      ok: true,
      value: "Acme, Inc.",
    });
    expect(parseFilterValue(region, "in", "EMEA, AMER,")).toEqual({
      ok: true,
      value: ["EMEA", "AMER"],
    });
  });

  it("reads numbers and two bounds for between", () => {
    expect(parseFilterValue(amount, "gte", "100")).toEqual({ ok: true, value: 100 });
    expect(parseFilterValue(amount, "between", "10, 20")).toEqual({ ok: true, value: [10, 20] });
    expect(parseFilterValue(amount, "between", "10")).toMatchObject({ ok: false });
    expect(parseFilterValue(amount, "eq", "ten")).toEqual({
      ok: false,
      message: "Amount takes numbers.",
    });
    expect(parseFilterValue(region, "eq", "  ")).toEqual({ ok: false, message: "Enter a value." });
  });
});

describe("filter chips", () => {
  it("counts 'is set' as complete without a value, and applies it as a value-free filter", () => {
    const chip: FilterChip = { filter: "churned_at", operator: "isNotNull", values: [] };
    expect(chipComplete(chip)).toBe(true);
    expect(filterOfChip(chip)).toEqual({ filter: "churned_at", operator: "isNotNull" });
    expect(chipComplete({ ...chip, operator: "eq" })).toBe(false);
  });

  const lists = ["eq", "neq", "in", "notIn"] as const;
  const chip: FilterChip = { filter: "carrier", operator: "eq", values: [] };

  it('turns "is" into "is any of" when a second value is picked, and back to a chip', () => {
    const one = toggleValue(chip, "DPD", lists);
    expect(filterOfChip(one)).toEqual({ filter: "carrier", operator: "eq", value: "DPD" });
    const two = toggleValue(one, "UPS", lists);
    expect(filterOfChip(two)).toEqual({
      filter: "carrier",
      operator: "in",
      value: ["DPD", "UPS"],
    });
    expect(chipOf(filterOfChip(two)!)).toEqual(two);
    expect(toggleValue(toggleValue(two, "UPS", lists), "DPD", lists).values).toEqual([]);
  });

  it("replaces the value when the filter takes only one", () => {
    const one = toggleValue(chip, "DPD", ["eq"]);
    expect(toggleValue(one, "UPS", ["eq"])).toEqual({ ...chip, values: ["UPS"] });
  });

  it("is incomplete without a value, and between needs both bounds", () => {
    expect(filterOfChip(chip)).toBeNull();
    expect(filterOfChip({ filter: "amount", operator: "between", values: [1] })).toBeNull();
    expect(chipValueText(chip)).toBe("Pick a value");
  });

  it("collapses three or more values to a count", () => {
    expect(chipValueText({ ...chip, operator: "in", values: ["A", "B"] })).toBe("A, B");
    expect(chipValueText({ ...chip, operator: "in", values: ["A", "B", null] })).toBe("3 values");
    expect(chipValueText({ ...chip, operator: "between", values: [1, 5] })).toBe("1 – 5");
  });

  it("keeps the values a new condition can take", () => {
    const many: FilterChip = { ...chip, operator: "in", values: ["A", "B"] };
    expect(withOperator(many, "notIn").values).toEqual(["A", "B"]);
    expect(withOperator(many, "neq").values).toEqual(["A"]);
    expect(withOperator(many, "gt").values).toEqual([]);
  });
});
