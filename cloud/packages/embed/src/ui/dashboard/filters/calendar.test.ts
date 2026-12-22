import { describe, expect, it } from "vitest";
import { dayLabel, monthGrid, monthLabel, shiftMonth } from "./calendar";

describe("the date menu's calendar", () => {
  it("lays a month out in weeks starting Monday", () => {
    const september = monthGrid({ year: 2026, month: 8 });
    // September 1, 2026 is a Tuesday.
    expect(september.slice(0, 2)).toEqual([null, "2026-09-01"]);
    expect(september.at(-1)).toBe("2026-09-30");
    expect(monthGrid({ year: 2024, month: 1 }).filter(Boolean)).toHaveLength(29);
  });

  it("moves between months across years and reads them aloud", () => {
    expect(shiftMonth({ year: 2026, month: 0 }, -1)).toEqual({ year: 2025, month: 11 });
    expect(monthLabel({ year: 2026, month: 8 })).toBe("September 2026");
    expect(dayLabel("2026-09-07")).toBe("September 7, 2026");
  });
});
