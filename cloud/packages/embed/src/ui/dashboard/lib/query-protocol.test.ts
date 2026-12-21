import { describe, expect, it } from "vitest";
import { OFFERED_GRAINS, tileQuerySchema } from "./document";
import { queryProtocolIssues } from "./query-protocol";

const ref = (name: string) => ({ kind: "reference", name }) as const;
const eq = (name: string, value: string) => ({
  kind: "comparison" as const,
  operator: "eq" as const,
  left: ref(name),
  right: { kind: "literal" as const, value },
});
const issues = (query: unknown) => {
  const parsed = tileQuerySchema.safeParse(query);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

describe("tile queries carry Core's analysis fields", () => {
  it("accepts calculations, limitBy, other, segments, timeKey and fill", () => {
    expect(
      issues({
        measures: ["revenue"],
        by: "month",
        timeKey: "shipped_at",
        fill: true,
        segments: ["enterprise"],
        calculations: [
          { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
          { name: "revenue_ytd", window: { measure: "revenue", toDate: "year" } },
          { name: "growth", formula: { op: "round", args: ["revenue_change_pct", 3] } },
        ],
      }),
    ).toEqual([]);
    expect(
      issues({
        dimensions: ["region", "product"],
        measures: ["revenue"],
        orderBy: [
          { field: "region", direction: "asc" },
          { field: "revenue", direction: "desc" },
        ],
        limitBy: { n: 3, by: ["region"] },
      }),
    ).toEqual([]);
    expect(
      issues({
        dimensions: ["country"],
        measures: ["revenue"],
        other: { dimension: "country", n: 5, measure: "revenue", label: "Rest" },
      }),
    ).toEqual([]);
  });

  it("accepts and/or/not groups and relative date ranges as filters", () => {
    expect(
      issues({
        measures: ["revenue"],
        filters: [
          {
            kind: "logical",
            operator: "or",
            operands: [
              eq("country", "US"),
              { kind: "logical", operator: "not", operand: eq("plan", "free") },
            ],
          },
          {
            kind: "comparison",
            operator: "inDateRange",
            left: ref("ordered_at"),
            right: { kind: "literal", value: "last 3 months" },
          },
        ],
      }),
    ).toEqual([]);
  });

  it("lets having and orderBy name a calculation's columns, and a query select only calculations", () => {
    expect(
      issues({
        by: "day",
        calculations: [{ name: "events_7d", window: { measure: "events", cumulative: true } }],
        having: [{ measure: "events_7d", operator: "gt", value: 10 }],
        orderBy: [{ field: "events_7d", direction: "desc" }],
      }),
    ).toEqual([]);
  });

  it("refuses with Core's grammar, saying what the field needs", () => {
    expect(
      issues({
        measures: ["revenue"],
        calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
      }),
    ).toEqual([
      "Not valid here: shift, window and compare need `by`, and window takes exactly one of trailing, toDate, cumulative.",
    ]);
    expect(
      issues({
        dimensions: ["region", "product"],
        measures: ["revenue"],
        limitBy: { n: 3, by: ["region"] },
      }),
    ).toEqual([
      "Not valid here: limitBy needs an orderBy, which decides the rows each group keeps.",
    ]);
    expect(
      issues({
        measures: ["revenue"],
        filters: [
          {
            kind: "comparison",
            operator: "inDateRange",
            left: ref("ordered_at"),
            right: { kind: "literal", value: "the last quarter" },
          },
        ],
      }),
    ).toEqual([
      'A value this can\'t take: inDateRange takes a range such as "last 3 months", "this year" or "year to date".',
    ]);
    // RFC 0029 (Core #1023): `not` takes one operand, never a list.
    const not = tileQuerySchema.safeParse({
      measures: ["revenue"],
      filters: [{ kind: "logical", operator: "not", operands: [eq("plan", "free")] }],
    });
    expect(not.success).toBe(false);
    expect(not.error?.issues[0]?.path).toEqual(["filters", 0]);
  });

  it("points each issue at its place in the query", () => {
    const parsed = tileQuerySchema.safeParse({
      dimensions: ["country"],
      measures: ["revenue"],
      calculations: [{ name: "share", share: { measure: "revenue", of: ["plan"] } }],
    });
    expect(parsed.error?.issues[0]?.path).toEqual(["calculations", 0, "share", "of", 0]);
  });

  it("keeps a stored query's older parts out of Core's check", () => {
    // `between` on an array literal predates Core's tuple rule; tiles saved with it still parse.
    expect(
      issues({
        measures: ["revenue"],
        filters: [
          {
            kind: "comparison",
            operator: "between",
            left: ref("amount"),
            right: {
              kind: "literal",
              value: { $hypequery: { type: "array", version: 1, values: [1, 10] } },
            },
          },
        ],
      }),
    ).toEqual([]);
  });

  it("keeps stored minute and hour tiles valid; new ones are offered day to year", () => {
    expect(issues({ measures: ["revenue"], by: "hour" })).toEqual([]);
    expect(issues({ measures: ["revenue"], by: "minute" })).toEqual([]);
    expect([...OFFERED_GRAINS]).toEqual(["day", "week", "month", "quarter", "year"]);
  });
});

describe("queryProtocolIssues per release", () => {
  const calculated = {
    measures: ["revenue"],
    by: "month",
    calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
  };

  it("accepts extension 2 fields where the release runs them", () => {
    expect(queryProtocolIssues(calculated)).toEqual([]);
    expect(queryProtocolIssues(calculated, { extension: 2, calculations: true })).toEqual([]);
  });

  it("refuses them by name, saying the deployment needs contract 3, where it doesn't", () => {
    expect(queryProtocolIssues(calculated, { extension: 1, calculations: false })).toEqual([
      {
        path: ["calculations"],
        message:
          "calculations needs a release on deployment contract 3, and this deployment's release is on contract 2: use transforms (derive, compare or topN) for arithmetic on the result, or publish a release with contract 3 features.",
      },
    ]);
  });

  it("checks nothing for a query with none of Core's analysis fields", () => {
    expect(
      queryProtocolIssues({ measures: ["not a name"] }, { extension: 1, calculations: false }),
    ).toEqual([]);
  });
});
