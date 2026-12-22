import { describe, expect, it } from "vitest";

import { jsonSafe } from "./json-safe";

describe("jsonSafe", () => {
  it("turns bigints into numbers when exact, strings otherwise, and dates into ISO strings", () => {
    expect(
      jsonSafe({
        total: 12n,
        huge: 2n ** 64n,
        at: new Date("2026-11-11T00:00:00.000Z"),
        days: [{ rest: 1n }],
      }),
    ).toEqual({
      total: 12,
      huge: "18446744073709551616",
      at: "2026-11-11T00:00:00.000Z",
      days: [{ rest: 1 }],
    });
  });
});
