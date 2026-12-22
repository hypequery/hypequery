import { describe, expect, it } from "vitest";
import { tileQuerySchema, type QueryFilter } from "./document";
import { DATE_PRESETS } from "./date-range";
import { queryProtocolIssues } from "./query-protocol";
import {
  RELATIVE_DATE_PRESETS,
  dateConditionFilter,
  dateConditionOf,
  hasRelativeDates,
  relativeDateLabel,
  relativeRangeDays,
  tileDateFilters,
  tileDateRangeLabel,
  todayIn,
} from "./tile-dates";
import type { DashboardDatasetFilters } from "./filter-catalog";

// A Sunday, late in UTC: already Monday in Sydney.
const now = new Date("2026-11-22T20:00:00.000Z");

describe("a tile's relative date range", () => {
  it("is sent as Core's inDateRange, which the app's schema and Core's grammar take", () => {
    const filter = dateConditionFilter("createdAt", { relative: "last 90 days" });
    expect(filter).toEqual({
      kind: "comparison",
      operator: "inDateRange",
      left: { kind: "reference", name: "createdAt" },
      right: { kind: "literal", value: "last 90 days" },
    });
    for (const value of RELATIVE_DATE_PRESETS) {
      const query = {
        measures: ["revenue"],
        by: "month" as const,
        timezone: "Europe/Madrid",
        filters: [dateConditionFilter("createdAt", { relative: value })],
      };
      expect(tileQuerySchema.safeParse(query).success).toBe(true);
      expect(queryProtocolIssues(query)).toEqual([]);
    }
  });

  it("holds inside an or group too", () => {
    const query = {
      measures: ["revenue"],
      filters: [
        {
          kind: "logical" as const,
          operator: "or" as const,
          operands: [
            dateConditionFilter("createdAt", { relative: "this quarter" }),
            dateConditionFilter("createdAt", { from: "2025-01-01", to: "2025-03-31" }),
          ],
        },
      ],
    };
    expect(tileQuerySchema.safeParse(query).success).toBe(true);
    expect(queryProtocolIssues(query)).toEqual([]);
  });

  it("writes fixed days as gte the first and lt the day after the last, as one and", () => {
    expect(dateConditionFilter("createdAt", { from: "2026-01-01", to: "2026-02-28" })).toEqual({
      kind: "logical",
      operator: "and",
      operands: [
        {
          kind: "comparison",
          operator: "gte",
          left: { kind: "reference", name: "createdAt" },
          right: { kind: "literal", value: "2026-01-01" },
        },
        {
          kind: "comparison",
          operator: "lt",
          left: { kind: "reference", name: "createdAt" },
          right: { kind: "literal", value: "2026-03-01" },
        },
      ],
    });
  });

  it("reads back what it writes, and nothing else", () => {
    for (const date of [
      { relative: "last 3 months" },
      { relative: "year to date" },
      { from: "2026-02-01", to: "2026-02-01" },
      { from: "2025-12-15", to: "2026-01-14" },
    ])
      expect(dateConditionOf(dateConditionFilter("createdAt", date))).toEqual({
        filter: "createdAt",
        date,
      });
    const cmp = (operator: string, value: unknown, name = "createdAt") =>
      ({
        kind: "comparison",
        operator,
        left: { kind: "reference", name },
        right: { kind: "literal", value },
      }) as QueryFilter;
    const and = (...operands: QueryFilter[]): QueryFilter => ({
      kind: "logical",
      operator: "and",
      operands,
    });
    for (const other of [
      cmp("inDateRange", "Last 30 days"),
      cmp("eq", "2026-01-01"),
      and(cmp("gte", "2026-01-01"), cmp("lt", "2026-01-01")),
      and(cmp("gte", "2026-01-01"), cmp("lt", "2026-02-01", "shippedAt")),
      and(cmp("gte", "2026-01-01T10:00:00Z"), cmp("lt", "2026-02-01")),
      and(cmp("gt", "2026-01-01"), cmp("lt", "2026-02-01")),
      and(cmp("gte", "2026-01-01"), cmp("lt", "2026-02-01"), cmp("eq", "x", "plan")),
    ])
      expect(dateConditionOf(other)).toBeNull();
  });

  it("reads as the dashboard's presets do where they share a name", () => {
    for (const shared of [
      "today",
      "last 7 days",
      "last 30 days",
      "last 90 days",
      "last 12 months",
      "month to date",
      "year to date",
    ])
      expect(Object.values(DATE_PRESETS)).toContain(relativeDateLabel(shared));
    expect(relativeDateLabel("this quarter")).toBe("This quarter");
    expect(relativeDateLabel("last month")).toBe("Previous month");
    expect(relativeDateLabel("last 1 month")).toBe("Previous month");
    expect(relativeDateLabel("last 6 weeks")).toBe("Last 6 weeks");
    expect(relativeDateLabel("quarter to date")).toBe("Quarter to date");
    expect(relativeDateLabel("yesterday")).toBe("Yesterday");
    expect(tileDateRangeLabel({ from: "2026-01-01", to: "2026-01-31" })).toBe(
      "2026-01-01 – 2026-01-31",
    );
  });

  it("shows the days Core resolves it to, in the tile's timezone", () => {
    // RFC 0029: last ranges are whole periods before the current one.
    expect(relativeRangeDays("last 7 days", now)).toEqual({ from: "2026-11-15", to: "2026-11-21" });
    expect(relativeRangeDays("last 3 months", now)).toEqual({
      from: "2026-08-01",
      to: "2026-10-31",
    });
    expect(relativeRangeDays("last month", now)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(relativeRangeDays("this quarter", now)).toEqual({
      from: "2026-10-01",
      to: "2026-12-31",
    });
    expect(relativeRangeDays("year to date", now)).toEqual({
      from: "2026-01-01",
      to: "2026-11-22",
    });
    expect(relativeRangeDays("today", now)).toEqual({ from: "2026-11-22", to: "2026-11-22" });
    // Weeks start on Sunday, as the week grain does: the 22nd is a Sunday.
    expect(relativeRangeDays("this week", now)).toEqual({ from: "2026-11-22", to: "2026-11-28" });
    expect(relativeRangeDays("last week", now)).toEqual({ from: "2026-11-15", to: "2026-11-21" });
    // In Sydney it's already the 23rd.
    expect(todayIn(now, "Australia/Sydney")).toBe("2026-11-23");
    expect(relativeRangeDays("yesterday", now, "Australia/Sydney")).toEqual({
      from: "2026-11-22",
      to: "2026-11-22",
    });
    expect(relativeRangeDays("last 9999 years", now)!.from).toBe("1900-01-01");
    expect(relativeRangeDays("last thirty days", now)).toBeNull();
  });

  it("finds a relative range anywhere in a query's filters", () => {
    const relative = dateConditionFilter("createdAt", { relative: "last 7 days" });
    const fixed = dateConditionFilter("createdAt", { from: "2026-01-01", to: "2026-01-31" });
    expect(hasRelativeDates([relative])).toBe(true);
    expect(hasRelativeDates([{ kind: "logical", operator: "not", operand: relative }])).toBe(true);
    expect(hasRelativeDates([fixed])).toBe(false);
    expect(hasRelativeDates(undefined)).toBe(false);
  });
});

describe("the filters a tile's dates can bound", () => {
  const catalog: DashboardDatasetFilters = {
    dataset: "orders",
    dateFilter: "createdAt",
    timeFilters: { createdAt: "createdAt", shippedAt: "shipped", cancelledAt: "cancelled" },
    countMeasure: null,
    filters: [
      { name: "region", label: "Region", operators: ["eq"], type: "string", field: "region" },
      {
        name: "createdAt",
        label: "Created",
        operators: ["gte", "lt"],
        type: "timestamp",
        field: "createdAt",
      },
      {
        name: "shipped",
        label: "Shipped",
        operators: ["gte", "lt", "eq"],
        type: "timestamp",
        field: "shippedAt",
      },
      {
        name: "cancelled",
        label: "Cancelled",
        operators: ["gte", "lt"],
        type: "timestamp",
        field: "cancelledAt",
      },
      { name: "seen", label: "Seen", operators: ["eq"], type: "timestamp", field: "seenAt" },
    ],
  };

  it("takes relative ranges only on a time axis, and fixed days on any bounded timestamp", () => {
    expect(Object.fromEntries(tileDateFilters(catalog, ["createdAt", "shippedAt"]))).toEqual({
      createdAt: { relative: true },
      shipped: { relative: true },
      cancelled: { relative: false },
    });
    // Without alternates, the time field alone.
    expect(tileDateFilters(catalog).get("shipped")).toEqual({ relative: false });
    expect(tileDateFilters(undefined).size).toBe(0);
  });
});
