import { describe, expect, it } from "vitest";

import { matchClaims, numbersIn } from "./claims";

describe("numbers in a reply", () => {
  it.each([
    ["£1.24M", 1_240_000],
    ["$3,512", 3512],
    ["12.5%", 12.5],
    ["4k", 4000],
    ["2.1bn", 2_100_000_000],
    ["-7", -7],
  ])("reads %s as %d", (text, value) => {
    expect(numbersIn(`It was ${text} in total.`).map((found) => found.value)).toEqual([value]);
  });

  it("skips years, dates and times", () => {
    expect(numbersIn("In 2026, on 2026-11-22 at 14:02, nothing happened.")).toEqual([]);
  });
});

describe("matchClaims", () => {
  const sources = [
    {
      answerId: "toolu_1",
      keyColumns: ["region"],
      rows: [
        { region: "EU", revenue: 1_236_500, share: 0.125 },
        { region: "US", revenue: "980000", share: 0.4 },
      ],
    },
  ];

  it("matches a number to its cell within the rounding shown", () => {
    const { claims, unmatched } = matchClaims("EU had £1.24M (12.5%), the US £980k.", sources);
    expect(unmatched).toBe(0);
    expect(claims).toEqual([
      {
        text: "£1.24M",
        value: 1_240_000,
        match: {
          answerId: "toolu_1",
          column: "revenue",
          rowKey: { region: "EU" },
          value: 1_236_500,
        },
      },
      {
        text: "12.5%",
        value: 12.5,
        match: { answerId: "toolu_1", column: "share", rowKey: { region: "EU" }, value: 0.125 },
      },
      {
        text: "£980k",
        value: 980_000,
        match: {
          answerId: "toolu_1",
          column: "revenue",
          rowKey: { region: "US" },
          value: "980000",
        },
      },
    ]);
  });

  it("marks a number no cell rounds to as unmatched", () => {
    const { claims, unmatched } = matchClaims("Revenue was £1.5M.", sources);
    expect(unmatched).toBe(1);
    expect(claims[0]).toEqual({ text: "£1.5M", value: 1_500_000 });
  });

  it("never matches a key column", () => {
    const { unmatched } = matchClaims("Store 12 led.", [
      { answerId: "a", keyColumns: ["store"], rows: [{ store: 12, sales: 3 }] },
    ]);
    expect(unmatched).toBe(1);
  });
});
