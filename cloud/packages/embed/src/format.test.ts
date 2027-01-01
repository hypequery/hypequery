import { describe, expect, it } from "vitest";
import { formatAxis, formatCompact, formatLabel, formatValue } from "./format";

describe("formatting", () => {
  it("formats numbers, currency and percentages for the locale", () => {
    expect(formatValue(1234567, undefined, "en-US")).toBe("1,234,567");
    expect(formatValue(0.4567, { kind: "percent", decimals: 1 }, "en-US")).toBe("45.7%");
    expect(formatValue(12.5, { kind: "currency", currency: "EUR", decimals: 2 }, "en-US")).toBe(
      "€12.50",
    );
    expect(formatValue("42", undefined, "en-US")).toBe("42");
    expect(formatValue(null)).toBe("–");
    expect(formatValue("EMEA")).toBe("EMEA");
  });

  it("shortens headline numbers past ten thousand, keeping smaller ones exact", () => {
    const usd = { kind: "currency", currency: "USD" } as const;
    expect(formatCompact(19_800_000, usd, "en-US")).toBe("$19.8M");
    expect(formatCompact(214_912, undefined, "en-US")).toBe("214.9K");
    expect(formatCompact("-25000", undefined, "en-US")).toBe("-25K");
    expect(formatCompact(9_876, undefined, "en-US")).toBe("9,876");
    expect(formatCompact(45.2, { ...usd, decimals: 2 }, "en-US")).toBe("$45.20");
    expect(formatCompact(0.123, { kind: "percent" }, "en-US")).toBe("12.3%");
    expect(formatCompact(null)).toBe("–");
  });

  it("writes a change with its sign, and no sign on zero (AN-V1)", () => {
    const change = { kind: "percent", decimals: 1, signed: true } as const;
    expect(formatValue(0.125, change, "en-US")).toBe("+12.5%");
    expect(formatValue(-0.04, change, "en-US")).toBe("-4.0%");
    expect(formatValue(0, change, "en-US")).toBe("0.0%");
    const usd = { kind: "currency", currency: "USD", signed: true } as const;
    expect(formatValue(40, usd, "en-US")).toBe("+$40.00");
    expect(formatAxis(0.25, change, "en-US")).toBe("+25%");
    expect(formatCompact(25_000, { kind: "number", signed: true }, "en-US")).toBe("+25K");
  });

  it("never writes a value that rounds to zero as -0", () => {
    const percent = { kind: "percent" } as const;
    // An axis tick a hair below zero, as chart scales produce.
    expect(formatAxis(-1e-17, percent, "en-US")).toBe("0%");
    expect(formatAxis(-0.1, percent, "en-US")).toBe("-10%");
    expect(formatValue(-0.0001, { kind: "number", decimals: 1 }, "en-US")).toBe("0.0");
  });

  it("labels dates and categories", () => {
    expect(formatLabel("2026-10-05T00:00:00Z", "en-US")).toBe("Oct 5, 2026");
    expect(formatLabel("DHL")).toBe("DHL");
  });
});

describe("period labels", () => {
  it("read ClickHouse timestamps as UTC, whatever the viewer's zone", async () => {
    const { formatPeriod } = await import("./format");
    expect(formatPeriod("2015-07-01 00:00:00", "month", "en-GB")).toBe("Jul 2015");
    expect(formatPeriod("2015-07-01", "day", "en-GB")).toBe("1 Jul 2015");
    expect(formatPeriod("2015-07-06", "week", "en-GB")).toBe("Week of 6 Jul 2015");
    expect(formatPeriod("2015-09-01 00:00:00", "quarter", "en-GB")).toBe("Q3 2015");
  });
  it("leaves the year off an axis only while all of it is this year", async () => {
    const { periodTicks } = await import("./format");
    const now = new Date("2026-06-01T00:00:00Z");
    const label = (values: string[]) => values.map(periodTicks(values, "day", "en-GB", now));
    expect(label(["2026-01-01", "2026-05-31"])).toEqual(["1 Jan", "31 May"]);
    // Across two years, and all in an earlier one.
    expect(label(["2025-12-29", "2026-12-29"])).toEqual(["29 Dec 2025", "29 Dec 2026"]);
    expect(label(["2025-02-01", "2025-02-02"])).toEqual(["1 Feb 2025", "2 Feb 2025"]);
  });
});
