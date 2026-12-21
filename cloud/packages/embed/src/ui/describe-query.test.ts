import { describe, expect, it } from "vitest";
import { describeFilter, describeQuery } from "./describe-query";

describe("describeQuery", () => {
  it("says how an answer is calculated in plain words, never SQL", () => {
    expect(
      describeQuery({
        measures: ["revenue"],
        dimensions: ["country"],
        by: "month",
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "status" },
            right: { kind: "literal", value: "paid" },
          },
        ],
        having: [{ measure: "revenue", operator: "gte", value: 1000 }],
        timezone: "Europe/Madrid",
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 10,
        transforms: [
          {
            op: "derive",
            name: "revenue_per_order",
            operator: "divide",
            left: "revenue",
            right: "orders",
          },
          {
            op: "topN",
            partitionBy: ["country"],
            orderBy: "revenue_per_order",
            direction: "desc",
            limit: 3,
          },
        ],
      }),
    ).toEqual([
      "Measures: revenue",
      "By: month, country",
      "Only where status is “paid”",
      "revenue is at least 1000",
      "Timezone: Europe/Madrid",
      "Sorted by revenue (highest first)",
      "At most 10 rows",
      "Calculated revenue_per_order: revenue ÷ orders",
      "Top 3 within each country, ranked by revenue_per_order (highest first)",
    ]);
  });

  it("reads ranges as 'between a and b' and lists with commas, in having and filters", () => {
    const list = (...values: unknown[]) => ({ $hypequery: { type: "list", values } });
    const filter = (operator: string, value: unknown) => ({
      kind: "comparison" as const,
      operator,
      left: { kind: "reference" as const, name: "amount" },
      right: { kind: "literal" as const, value },
    });
    expect(
      describeQuery({
        measures: ["revenue"],
        filters: [filter("between", list(5, 50)), filter("in", list("a", "b"))] as never,
        having: [
          { measure: "revenue", operator: "between", value: [10, 20] },
          { measure: "revenue", operator: "in", value: [1, 2, 3] },
          { measure: "revenue", operator: "notIn", value: [4, 5] },
        ],
      }),
    ).toEqual([
      "Measures: revenue",
      "Only where amount is between 5 and 50",
      "Only where amount is one of “a”, “b”",
      "revenue is between 10 and 20",
      "revenue is one of 1, 2, 3",
      "revenue is not one of 4, 5",
    ]);
  });

  it("says what Core calculations, Top N per group, Other, segments and time keys do", () => {
    expect(
      describeQuery({
        measures: ["revenue"],
        dimensions: ["region", "product"],
        by: "month",
        timeKey: "shipped_at",
        fill: true,
        segments: ["enterprise"],
        calculations: [
          { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
          { name: "yoy", compare: { to: "previousYear", measures: ["revenue"] } },
          {
            name: "revenue_7d",
            window: { measure: "revenue", trailing: { amount: 7, unit: "day" } },
          },
          { name: "revenue_ytd", window: { measure: "revenue", toDate: "year" } },
          { name: "running", window: { measure: "revenue", cumulative: true } },
          { name: "last_year", shift: { measure: "revenue", amount: 1, unit: "year" } },
          {
            name: "mobile_revenue",
            filter: {
              measure: "revenue",
              where: [
                {
                  kind: "comparison",
                  operator: "eq",
                  left: { kind: "reference", name: "device" },
                  right: { kind: "literal", value: "mobile" },
                },
              ],
            },
          },
          { name: "per_order", formula: { op: "divide", args: ["revenue", "orders"] } },
          { name: "growth", formula: { op: "percentChange", args: ["revenue", "last_year"] } },
          { name: "rank_in_region", rank: { measure: "revenue", within: ["region"] } },
          { name: "share", share: { measure: "revenue", of: ["region"] } },
          { name: "share_all", share: { measure: "revenue" } },
        ],
        orderBy: [
          { field: "region", direction: "asc" },
          { field: "revenue", direction: "desc" },
        ],
        limitBy: { n: 3, by: ["region"] },
      }),
    ).toEqual([
      "Measures: revenue",
      "By: month, region, product",
      "Over time by shipped_at",
      "Every month shown, empty ones included",
      "Only the enterprise segment",
      "Compared revenue with the previous period: previous value, change and % change",
      "Compared revenue with the same period a year earlier: previous value, change and % change",
      "revenue_7d: revenue over the trailing 7 days",
      "revenue_ytd: revenue, year to date",
      "running: revenue, running total",
      "last_year: revenue 1 year earlier",
      "mobile_revenue: revenue only where device is “mobile”",
      "per_order: revenue ÷ orders",
      "growth: % change of revenue from last_year",
      "rank_in_region: rank by revenue (highest first) within each region",
      "share: share of each region's revenue",
      "share_all: share of the total revenue",
      "Sorted by region (lowest first), revenue (highest first)",
      "The first 3 in each region, in that order",
    ]);
  });

  it("reads relative ranges and or/not filters in words, and the rest as Other", () => {
    expect(
      describeQuery({
        measures: ["revenue"],
        dimensions: ["country"],
        filters: [
          {
            kind: "comparison",
            operator: "inDateRange",
            left: { kind: "reference", name: "ordered_at" },
            right: { kind: "literal", value: "last 3 months" },
          },
          {
            kind: "comparison",
            operator: "inDateRange",
            left: { kind: "reference", name: "ordered_at" },
            right: { kind: "literal", value: "year to date" },
          },
          {
            kind: "logical",
            operator: "or",
            operands: [
              {
                kind: "comparison",
                operator: "eq",
                left: { kind: "reference", name: "country" },
                right: { kind: "literal", value: "US" },
              },
              {
                kind: "logical",
                operator: "not",
                operand: {
                  kind: "comparison",
                  operator: "isNull",
                  left: { kind: "reference", name: "plan" },
                },
              },
            ],
          },
        ],
        other: { dimension: "country", n: 5, measure: "revenue" },
      }),
    ).toEqual([
      "Measures: revenue",
      "By: country",
      "Only where ordered_at is in the last 3 months",
      "Only where ordered_at is in year to date",
      "Only where country is “US” or plan is set",
      "The top 5 country values by revenue; the rest as “Other”",
    ]);
  });

  it("describes logical filters stored by older answer cards", () => {
    expect(
      describeFilter({
        kind: "logical",
        operator: "or",
        operands: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "country" },
            right: { kind: "literal", value: "US" },
          },
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "country" },
            right: { kind: "literal", value: "FR" },
          },
        ],
      }),
    ).toBe("(country is “US” or country is “FR”)");
  });

  it("does not crash on unary or malformed historical filters", () => {
    expect(
      describeFilter({
        kind: "comparison",
        operator: "isNull",
        left: { kind: "reference", name: "country" },
      }),
    ).toBe("country is not set");
    expect(describeFilter({ kind: "logical", operator: "or", operands: [] })).toBe(
      "an unsupported filter",
    );
  });
});
