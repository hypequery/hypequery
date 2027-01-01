import { describe, expect, it } from "vitest";
import { calculationLabels, type QueryCalculation } from "../lib/calculations";
import { tileQuerySchema } from "../lib/document";
import {
  CALCULATION_CHOICES,
  calculationName,
  choiceBlocked,
  choiceOf,
  fitCalculationsToGrain,
  maxWindowAmount,
  newCalculation,
  shiftUnits,
  toDateGrainsFor,
  windowUnits,
  withoutInputs,
} from "./calculation-draft";

const at = (by: "day" | "month" | null, inputs = ["revenue", "orders"]) => ({
  inputs,
  by,
  calculations: [] as QueryCalculation[],
  taken: ["revenue", "orders", "region"],
});

describe("the tile editor's calculations", () => {
  it("writes each choice as chat writes it, and Core's envelope takes it", () => {
    const written = Object.fromEntries(
      CALCULATION_CHOICES.map(({ choice }) => [choice, newCalculation(choice, at("day"))]),
    );
    expect(written).toEqual({
      trailing: {
        name: "revenue_trailing",
        window: { measure: "revenue", trailing: { amount: 7, unit: "day" } },
      },
      toDate: { name: "revenue_to_date", window: { measure: "revenue", toDate: "month" } },
      cumulative: {
        name: "revenue_running_total",
        window: { measure: "revenue", cumulative: true },
      },
      previous: { name: "revenue_prior", shift: { measure: "revenue", amount: 1, unit: "day" } },
      change: { name: "vs_previous", compare: { to: "previousPeriod", measures: ["revenue"] } },
      share: { name: "revenue_share", share: { measure: "revenue" } },
      rank: { name: "revenue_rank", rank: { measure: "revenue" } },
      ratio: { name: "revenue_vs_orders", formula: { op: "divide", args: ["revenue", "orders"] } },
    });
    // All of them on one query, in order, as the document and Core's envelope check it.
    const query = {
      dimensions: ["region"],
      measures: ["revenue", "orders"],
      by: "day",
      calculations: Object.values(written),
    };
    const parsed = tileQuerySchema.safeParse(query);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)).toEqual([]);
    // Each reads back as the choice it was made from.
    expect(Object.values(written).map((entry) => choiceOf(entry!))).toEqual(
      CALCULATION_CHOICES.map(({ choice }) => choice),
    );
  });

  it("names columns with fresh, valid identifiers", () => {
    expect(calculationName("revenue_share", ["revenue_share", "revenue_share_2"])).toBe(
      "revenue_share_3",
    );
    expect(calculationName("customer.ltv_rank", [])).toBe("customer_ltv_rank");
    expect(calculationName("7d", [])).toBe("c_7d");
    expect(calculationName("x".repeat(200), [])).toMatch(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
    const second = newCalculation("share", {
      ...at(null),
      calculations: [{ name: "revenue_share", share: { measure: "revenue" } }],
    });
    expect(second?.name).toBe("revenue_share_2");
  });

  it("compares a measure once: a second compare takes the next measure", () => {
    const first = newCalculation("change", at("month"))!;
    const second = newCalculation("change", { ...at("month"), calculations: [first] });
    expect(second).toEqual({
      name: "vs_previous_2",
      compare: { to: "previousPeriod", measures: ["orders"] },
    });
    expect(
      choiceBlocked("change", {
        ...at("month"),
        calculations: [first, second!],
        timeField: true,
        count: 2,
        compared: false,
      }),
    ).toBe("Every measure is compared already.");
  });

  it("says why a choice can't be added yet", () => {
    const context = { ...at(null), timeField: true, count: 0, compared: false };
    expect(choiceBlocked("trailing", context)).toBe("Needs a time grain: pick one under “over”.");
    expect(choiceBlocked("previous", { ...context, timeField: false })).toMatch(/no time field/);
    expect(choiceBlocked("share", context)).toBeNull();
    expect(choiceBlocked("ratio", { ...context, inputs: ["revenue"] })).toBe(
      "Pick two measures first.",
    );
    expect(choiceBlocked("rank", { ...context, inputs: [] })).toBe("Pick a measure first.");
    expect(choiceBlocked("change", { ...context, by: "month", compared: true })).toMatch(
      /compared already/,
    );
    expect(choiceBlocked("share", { ...context, count: 20 })).toMatch(/at most 20/);
    expect(newCalculation("trailing", at(null))).toBeNull();
  });

  it("says a measure from a related dataset can't be calculated on", () => {
    const context = { ...at("month"), timeField: true, count: 0, compared: false };
    const joined = ["customer.lifetimeValue"];
    expect(choiceBlocked("rank", { ...context, inputs: [], joined })).toMatch(
      /from a related dataset can't be calculated on/,
    );
    expect(choiceBlocked("ratio", { ...context, inputs: ["revenue"], joined })).toMatch(
      /^Pick two of this dataset's own measures/,
    );
    expect(choiceBlocked("trailing", { ...context, inputs: ["revenue"], joined })).toBeNull();
  });

  it("drops calculations reading a column no longer made, and those reading theirs", () => {
    const calculations: QueryCalculation[] = [
      {
        name: "emea_7d",
        window: { measure: "revenue_where_1", trailing: { amount: 7, unit: "day" } },
      },
      { name: "emea_rank", rank: { measure: "emea_7d" } },
      { name: "mom", compare: { to: "previousPeriod", measures: ["revenue", "revenue_where_1"] } },
      { name: "growth_rank", rank: { measure: "revenue_where_1_change_pct" } },
      { name: "revenue_share", share: { measure: "revenue" } },
    ];
    expect(withoutInputs(calculations, ["revenue_where_1"])).toEqual([
      { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
      { name: "revenue_share", share: { measure: "revenue" } },
    ]);
  });

  it("labels a ratio or difference of two measures, and other formulas as named", () => {
    const labels = calculationLabels(
      {
        calculations: [
          { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
          { name: "gap", formula: { op: "subtract", args: ["revenue", "orders"] } },
          { name: "lift", formula: { op: "percentChange", args: ["revenue", "orders"] } },
          { name: "rounded", formula: { op: "round", args: ["revenue", 2] } },
        ],
      },
      (name) => ({ revenue: "Revenue", orders: "Orders" })[name] ?? name,
    );
    expect(labels).toEqual({
      aov: "Revenue / Orders",
      gap: "Revenue − Orders",
      lift: "Revenue vs Orders (% change)",
    });
  });

  it("doesn't offer totals per group or per-group values: they're dataset measures (decision 0032)", () => {
    const total: QueryCalculation = { name: "t", total: { measure: "revenue", of: ["region"] } };
    const nested: QueryCalculation = {
      name: "n",
      nested: { measure: "orders", grain: ["day"], then: "max" },
    };
    expect(CALCULATION_CHOICES.map(({ choice }) => choice)).not.toContain("nested");
    // One a tile still holds is no choice of the editor's: a chip it can only remove.
    expect([choiceOf(total), choiceOf(nested)]).toEqual([null, null]);
    // It still goes with the measure it reads.
    expect(withoutInputs([total, nested], ["orders"])).toEqual([total]);
  });
});

describe("time calculations follow Core's grain rules", () => {
  it("offers window units the grain counts in whole periods, in its family", () => {
    expect(windowUnits("day")).toEqual(["day", "week"]);
    expect(windowUnits("week")).toEqual(["week"]);
    expect(windowUnits("month")).toEqual(["month", "quarter", "year"]);
    expect(windowUnits("year")).toEqual(["year"]);
    // A shift may also move by calendar units at a finer grain.
    expect(shiftUnits("day")).toEqual(["day", "week", "month", "quarter", "year"]);
    expect(shiftUnits("month")).toEqual(["month", "quarter", "year"]);
  });

  it("offers a period to date only over a coarser period Core takes", () => {
    expect(toDateGrainsFor("day")).toEqual(["week", "month", "quarter", "year"]);
    expect(toDateGrainsFor("month")).toEqual(["quarter", "year"]);
    expect(toDateGrainsFor("week")).toEqual([]);
    expect(toDateGrainsFor("year")).toEqual([]);
    expect(
      choiceBlocked("toDate", { ...at("month"), timeField: true, count: 0, compared: false }),
    ).toBeNull();
    expect(
      choiceBlocked("toDate", {
        ...at(null),
        by: "year" as never,
        timeField: true,
        count: 0,
        compared: false,
      }),
    ).toMatch(/finer grain than year/);
  });

  it("refits a window and a shift when the grain changes (3 days over months is refused)", () => {
    const calculations: QueryCalculation[] = [
      { name: "trailing", window: { measure: "revenue", trailing: { amount: 3, unit: "day" } } },
      { name: "prior", shift: { measure: "revenue", amount: 1, unit: "day" } },
      { name: "to_date", window: { measure: "revenue", toDate: "month" } },
    ];
    expect(fitCalculationsToGrain(calculations, "month")).toEqual([
      // The month grain's usual window, not "3 months" from "3 days" by chance.
      { name: "trailing", window: { measure: "revenue", trailing: { amount: 3, unit: "month" } } },
      { name: "prior", shift: { measure: "revenue", amount: 1, unit: "month" } },
      { name: "to_date", window: { measure: "revenue", toDate: "quarter" } },
    ]);
    // What already fits is left alone.
    expect(fitCalculationsToGrain(calculations, "day")).toEqual(calculations);
  });

  it("refits a window to the grain's usual one, not a bigger unit of the same number", () => {
    const seven: QueryCalculation[] = [
      { name: "w", window: { measure: "revenue", trailing: { amount: 7, unit: "day" } } },
    ];
    expect(fitCalculationsToGrain(seven, "week")).toEqual([
      { name: "w", window: { measure: "revenue", trailing: { amount: 4, unit: "week" } } },
    ]);
  });

  it("keeps a window within 1,000 periods", () => {
    expect(maxWindowAmount("week", "day")).toBe(142);
    expect(maxWindowAmount("day", "day")).toBe(1000);
    const [fitted] = fitCalculationsToGrain(
      [{ name: "w", window: { measure: "revenue", trailing: { amount: 900, unit: "week" } } }],
      "day",
    );
    expect(fitted).toEqual({
      name: "w",
      window: { measure: "revenue", trailing: { amount: 142, unit: "week" } },
    });
  });

  it("holds time calculations back while the tile has a condition on results", () => {
    const context = { ...at("month"), timeField: true, count: 0, compared: false, conditions: 1 };
    for (const choice of ["trailing", "toDate", "cumulative", "previous", "change"] as const)
      expect(choiceBlocked(choice, context)).toMatch(/condition on results/);
    expect(choiceBlocked("share", context)).toBeNull();
  });
});
