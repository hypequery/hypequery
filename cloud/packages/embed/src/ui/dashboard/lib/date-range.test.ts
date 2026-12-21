import { describe, expect, it } from "vitest";
import { dateRangeDays, shiftRange } from "./date-range";

describe("dateRangeDays", () => {
  it("ends a rolling range on the day it ends, not the day before", () => {
    const now = new Date("2026-04-14T15:30:00Z");
    expect(dateRangeDays({ preset: "last-hour" }, now)).toEqual({
      from: "2026-04-14",
      to: "2026-04-14",
    });
    expect(dateRangeDays({ preset: "last-24-hours" }, now)).toEqual({
      from: "2026-04-13",
      to: "2026-04-14",
    });
    expect(shiftRange({ preset: "last-hour" }, now, "earlier")).toEqual({
      from: "2026-04-13",
      to: "2026-04-13",
    });
  });

  it("still ends a day-edged range on its last day", () => {
    const now = new Date("2026-04-14T15:30:00Z");
    expect(dateRangeDays({ preset: "today" }, now)).toEqual({
      from: "2026-04-14",
      to: "2026-04-14",
    });
    expect(dateRangeDays({ preset: "last-7-days" }, now)).toEqual({
      from: "2026-04-08",
      to: "2026-04-14",
    });
  });
});
