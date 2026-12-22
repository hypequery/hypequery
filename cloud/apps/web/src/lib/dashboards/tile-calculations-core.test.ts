import { rehydrateProtocolDatasets } from "@hypequery/datasets";
import { validateDatasetQuery } from "@hypequery/datasets/internal";
import { validateSemanticOperation } from "@hypequery/deployment";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  CALCULATION_CHOICES,
  choiceBlocked,
  measureFilterBlocked,
  measureShapes,
  newCalculation,
} from "@hypequery/embed/internal/dashboard";
import { describe, expect, it } from "vitest";
import { dashboardFieldCatalog } from "./field-catalog";

/*
 * The tile editor offers a calculation or a measure's own filter only where
 * Core takes it: its data plane (`validateSemanticOperation`) and its planner
 * (`validateDatasetQuery`, which plans calculations): no running total of an
 * average, no filter on a latest value, no total of a trailing average.
 * Checked against Core itself, so the two can't drift apart.
 */

const AGGREGATIONS = [
  "sum",
  "count",
  "countDistinct",
  "avg",
  "min",
  "max",
  "argMax",
  "argMin",
] as const;

/** Time measures over a sum and an average, and a derived measure reading one (contract 3). */
const TIME_MEASURES = [
  {
    kind: "window",
    name: "sum_7d",
    measure: "sum",
    trailing: { amount: 7, unit: "day" },
    requiresTimeRange: true,
  },
  {
    kind: "window",
    name: "avg_7d",
    measure: "avg",
    trailing: { amount: 7, unit: "day" },
    requiresTimeRange: true,
  },
  {
    kind: "shift",
    name: "count_prior",
    measure: "count",
    interval: { amount: 1, unit: "day" },
    requiresTimeRange: true,
  },
  {
    kind: "derived",
    name: "sum_7d_per_count",
    uses: [
      { alias: "a", measure: "sum_7d" },
      { alias: "b", measure: "count" },
    ],
    expression: {
      kind: "binary",
      operator: "divide",
      left: { kind: "reference", name: "a" },
      right: { kind: "reference", name: "b" },
    },
  },
];

const dataset = {
  name: "sales",
  source: "sales",
  tenant: { kind: "not-required" },
  endpoint: {
    path: "/api/analytics/datasets/sales/query",
    access: { kind: "authenticated", roles: [], scopes: [] },
    tenant: { kind: "not-required" },
  },
  timeField: "day",
  dimensions: [
    {
      name: "day",
      type: "timestamp",
      source: { kind: "column", column: "day" },
      groupable: true,
      filterable: true,
    },
    {
      name: "region",
      type: "string",
      source: { kind: "column", column: "region" },
      groupable: true,
      filterable: true,
    },
    {
      name: "amount",
      type: "number",
      source: { kind: "column", column: "amount" },
      groupable: false,
      filterable: false,
    },
  ],
  measures: [
    ...AGGREGATIONS.map((aggregation) => ({
      name: aggregation,
      aggregation,
      field: "amount",
      ...(aggregation.startsWith("arg") ? { argField: "day" } : {}),
      filters: [],
    })),
    ...TIME_MEASURES,
  ],
  filters: [],
  relationships: [],
};
const deployment = {
  kind: "hypequery-deployment",
  datasets: [dataset],
} as unknown as ProtocolDeploymentContractAnyVersion;
const LIMITS = { maxRows: 1000, maxOffset: 0, maxDimensions: 10, maxMeasures: 20, maxFilters: 20 };

const catalog = dashboardFieldCatalog(deployment, new Set(["sales"]), true)[0]!;
const shapes = measureShapes(catalog.measures);
const planned = rehydrateProtocolDatasets([dataset as never]).sales!;

/**
 * Core's refusals for a query of one measure with one calculation, by `by`
 * (a month, or a day for a trailing week, which spans whole days only): the
 * data plane's violations, then the planner's errors over a bounded range
 * (not for a filter calculation, whose conditions the planner reads flat).
 */
function coreRefuses(measure: string, calculation: object, by: "month" | "day" = "month") {
  const operation = {
    dataset: "sales",
    measures: [measure],
    dimensions: [],
    filters: [],
    by,
    calculations: [calculation],
  };
  const violations = validateSemanticOperation(
    operation as never,
    dataset as never,
    new Map([["sales", dataset as never]]),
    LIMITS,
  )
    .filter((violation) => violation.path.startsWith("$.operation.calculations"))
    .map((violation) => violation.message);
  if ("filter" in calculation) return violations;
  const { errors } = validateDatasetQuery(planned, {
    measures: [measure],
    by,
    filters: [{ field: "day", operator: "between", value: ["2026-01-01", "2026-03-01"] }],
    calculations: [calculation],
  } as never);
  return [...violations, ...errors];
}

describe("calculations the tile editor offers, against Core's data plane", () => {
  it("carries each base measure's aggregation into the catalog", () => {
    expect(catalog.measures.map((measure) => [measure.name, measure.aggregation])).toEqual([
      ...AGGREGATIONS.map((aggregation) => [aggregation, aggregation]),
      // A time measure carries the aggregation of the base measure it wraps.
      ["sum_7d", "sum"],
      ["avg_7d", "avg"],
      ["count_prior", "count"],
      ["sum_7d_per_count", undefined],
    ]);
    expect(shapes.get("sum_7d_per_count")).toEqual({ kind: "derived", overTime: true });
  });

  // A share re-aggregates a measure that doesn't add up from source rows, which a measure
  // over time has no form for unless it adds up; a previous value reads nothing over time.
  for (const choice of ["share", "previous"] as const) {
    it(`offers "${choice}" on a measure over time exactly where Core takes it`, () => {
      for (const measure of TIME_MEASURES.map((entry) => entry.name)) {
        const context = {
          inputs: [measure],
          by: "day" as const,
          timeField: true,
          calculations: [],
          count: 0,
          compared: false,
          taken: [...AGGREGATIONS, "day", "region"],
          shapes,
        };
        const blocked = choiceBlocked(choice, context);
        const written = newCalculation(choice, { ...context, shapes: new Map() })!;
        const refused = coreRefuses(measure, written, "day");
        expect({ measure, offered: !blocked }).toEqual({ measure, offered: !refused.length });
      }
    });
  }

  for (const { choice } of CALCULATION_CHOICES.filter((entry) => entry.choice !== "ratio")) {
    it(`offers "${choice}" on exactly the measures Core takes it for`, () => {
      for (const measure of AGGREGATIONS) {
        const context = {
          inputs: [measure],
          by: "month" as const,
          timeField: true,
          calculations: [],
          count: 0,
          compared: false,
          taken: [...AGGREGATIONS, "day", "region"],
          shapes,
        };
        const blocked = choiceBlocked(choice, context);
        // What the editor would write without the check, to ask Core about it.
        const written = newCalculation(choice, { ...context, shapes: new Map() })!;
        const refused = coreRefuses(measure, written);
        expect({ measure, offered: !blocked }).toEqual({ measure, offered: !refused.length });
        if (!blocked) expect(newCalculation(choice, context)).toEqual(written);
      }
    });
  }

  it("holds a running total back on an average, with a reason, and Core agrees", () => {
    const reason = choiceBlocked("cumulative", {
      inputs: ["avg"],
      by: "month",
      timeField: true,
      calculations: [],
      count: 0,
      compared: false,
      shapes,
    });
    expect(reason).toMatch(/sum, count, min or max/);
    expect(coreRefuses("avg", { name: "t", window: { measure: "avg", cumulative: true } })[0]).toBe(
      "Cannot accumulate avg; use sum, count, min, or max.",
    );
  });

  it("offers a measure's own filter on exactly the measures Core filters", () => {
    for (const measure of catalog.measures) {
      const calculation = {
        name: `${measure.name}_in_eu`,
        filter: {
          measure: measure.name,
          where: [
            {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "region" },
              right: { kind: "literal", value: "EU" },
            },
          ],
        },
      };
      const refused = coreRefuses(measure.name, calculation);
      expect({ measure: measure.name, offered: !measureFilterBlocked(measure) }).toEqual({
        measure: measure.name,
        offered: !refused.length,
      });
    }
  });
});
