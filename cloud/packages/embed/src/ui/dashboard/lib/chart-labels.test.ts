import { describe, expect, it } from "vitest";
import type { ChartSpec } from "./document";
import { inLookOf } from "./chart-labels";

describe("a compared tile's chart in the tile's own look", () => {
  const ran: ChartSpec = {
    type: "line",
    x: "period",
    y: ["users", "users_previous"],
    compare: "previous-period",
    previous: { users_previous: { of: "users", period: "31 days earlier" } },
    labels: { users: "Old name", users_previous: "Users (31 days earlier)" },
    formats: { users: { kind: "percent" }, users_previous: { kind: "number" } },
    referenceLines: [{ value: 10 }],
    display: { curve: "smooth", dataLabels: true },
  };

  it("draws the run's columns with the look as it is now, not as it ran", () => {
    const own: ChartSpec = {
      type: "line",
      x: "period",
      y: ["users"],
      labels: { users: "People" },
      display: { curve: "step" },
    };
    expect(inLookOf(ran, own)).toEqual({
      type: "line",
      x: "period",
      y: ["users", "users_previous"],
      compare: "previous-period",
      previous: ran.previous,
      labels: { users: "People", users_previous: "Users (31 days earlier)" },
      formats: { users_previous: { kind: "number" } },
      // What was switched off or removed since stays gone.
      display: { curve: "step" },
    });
  });
});
