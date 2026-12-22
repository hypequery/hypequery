import type { AnswerQuery } from "./run-query";

/**
 * Which query answers which kind of question: the pattern
 * table the Production and embedded prompts share. Each row carries a worked
 * example in `run_query`'s query shape; the prompt shows only the table (the
 * tool schema has the examples), and tests check every example validates.
 */
export type QueryPattern = {
  readonly ask: string;
  readonly use: string;
  readonly example: AnswerQuery;
};

const cmp = (name: string, operator: "eq", value: string) =>
  ({
    kind: "comparison",
    operator,
    left: { kind: "reference", name },
    right: { kind: "literal", value },
  }) as const;
const asc = (field: string) => ({ field, direction: "asc" as const });
const desc = (field: string) => ({ field, direction: "desc" as const });

export const QUERY_PATTERNS: readonly QueryPattern[] = [
  {
    ask: "MoM or YoY % change, vs last year",
    use: "`by` with a compare calculation (previousPeriod or previousYear); a shift for one earlier value",
    example: {
      measures: ["revenue"],
      by: "month",
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
    },
  },
  {
    ask: "rolling, trailing, to date, running total",
    use: "`by` with a window calculation (trailing, toDate, cumulative)",
    example: {
      measures: ["revenue"],
      by: "day",
      calculations: [
        {
          name: "revenue_7d",
          window: { measure: "revenue", trailing: { amount: 7, unit: "day" } },
        },
      ],
    },
  },
  {
    ask: "rank, share of total",
    use: "a rank or share calculation",
    example: {
      dimensions: ["country"],
      measures: ["revenue"],
      calculations: [
        { name: "revenue_rank", rank: { measure: "revenue" } },
        { name: "revenue_share", share: { measure: "revenue" } },
      ],
    },
  },
  {
    ask: "a group's total on every row, an average of per-customer or per-day values",
    use: "a total calculation; a nested calculation (a grain, then avg, sum, min or max)",
    example: {
      dimensions: ["region", "product"],
      measures: ["revenue"],
      calculations: [
        { name: "region_revenue", total: { measure: "revenue", of: ["region"] } },
        {
          name: "revenue_per_customer",
          nested: { measure: "revenue", grain: ["customer"], then: "avg" },
        },
      ],
    },
  },
  {
    ask: "a line per filtered variant (mobile vs desktop)",
    use: "filter calculations",
    example: {
      measures: ["events"],
      by: "week",
      calculations: [
        {
          name: "mobile_events",
          filter: { measure: "events", where: [cmp("device", "eq", "mobile")] },
        },
      ],
    },
  },
  {
    ask: "a ratio of two numbers",
    use: "a formula calculation",
    example: {
      measures: ["revenue", "orders"],
      calculations: [{ name: "per_order", formula: { op: "divide", args: ["revenue", "orders"] } }],
    },
  },
  {
    ask: "top N per group",
    use: "limitBy, with orderBy saying which rows each group keeps",
    example: {
      dimensions: ["region", "product"],
      measures: ["revenue"],
      orderBy: [asc("region"), desc("revenue")],
      limitBy: { n: 5, by: ["region"] },
    },
  },
  {
    ask: "top N plus the rest",
    use: "other",
    example: {
      dimensions: ["country"],
      measures: ["revenue"],
      other: { dimension: "country", n: 5, measure: "revenue" },
    },
  },
  {
    ask: "above or below a threshold",
    use: "having",
    example: {
      dimensions: ["country"],
      measures: ["revenue"],
      having: [{ measure: "revenue", operator: "gt", value: 1000 }],
    },
  },
  {
    ask: '"X or Y", "not X"',
    use: "a logical or / not filter",
    example: {
      measures: ["revenue"],
      filters: [
        {
          kind: "logical",
          operator: "or",
          operands: [cmp("country", "eq", "US"), cmp("plan", "eq", "pro")],
        },
      ],
    },
  },
  {
    ask: '"last 3 months", "year to date"',
    use: "an inDateRange filter",
    example: {
      measures: ["revenue"],
      by: "month",
      filters: [
        {
          kind: "comparison",
          operator: "inDateRange",
          left: { kind: "reference", name: "order_date" },
          right: { kind: "literal", value: "last 3 months" },
        },
      ],
    },
  },
  {
    ask: "a trend that must show empty periods",
    use: "fill: true, with a bounded time range",
    example: {
      measures: ["revenue"],
      by: "day",
      fill: true,
      filters: [
        {
          kind: "comparison",
          operator: "inDateRange",
          left: { kind: "reference", name: "order_date" },
          right: { kind: "literal", value: "last 30 days" },
        },
      ],
    },
  },
  {
    ask: '"by ship date"',
    use: "timeKey, one of the dataset's time fields",
    example: { measures: ["revenue"], by: "month", timeKey: "shipped_at" },
  },
  {
    ask: "a named segment",
    use: "segments, only where the dataset lists them",
    example: { measures: ["revenue"], segments: ["enterprise"] },
  },
];

/** How the chart shows them (AN-V1): one chart for several values, and comparisons drawn. */
export const CHART_RULE =
  "- Several measures, or a measure and its calculations, go on one chart (lines over time, bars across categories): chart.layout overlay (a second axis comes when units differ); small-multiples only when asked. " +
  "For a comparison, add its calculation and set chart.compare: the earlier period draws dashed beside the current one, and a number shows its change.";

/** The table as the prompts show it: one line per pattern, then how the chart shows them. */
export const QUERY_PATTERN_RULE = `- Put every figure the user asks for in the query, so the card shows it, and never work one out in prose. Which query fits:
${QUERY_PATTERNS.map((pattern) => `  - ${pattern.ask}: ${pattern.use}`).join("\n")}
${CHART_RULE}`;
