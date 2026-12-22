import { describe, expect, it } from "vitest";

import { toPlainJson } from "./plain-json";

describe("toPlainJson", () => {
  it("normalizes nested null-prototype objects without changing JSON data", () => {
    const nested = Object.assign(Object.create(null) as Record<string, unknown>, {
      environment: "production",
    });
    const input = Object.assign(Object.create(null) as Record<string, unknown>, {
      target: nested,
      releases: [nested],
    });

    const result = toPlainJson(input);

    expect(result).toEqual({
      target: { environment: "production" },
      releases: [{ environment: "production" }],
    });
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.target)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(result.releases[0])).toBe(Object.prototype);
  });
});
