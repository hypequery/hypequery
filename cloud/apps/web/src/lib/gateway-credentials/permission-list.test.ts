import { describe, expect, it } from "vitest";

import { parsePermissionList, validatePermissionList } from "./permission-list";

describe("gateway credential permission lists", () => {
  it("trims, de-duplicates, sorts, and removes empty values", () => {
    expect(parsePermissionList(" orders:read, analyst, orders:read,  ")).toEqual([
      "analyst",
      "orders:read",
    ]);
  });

  it("accepts an empty least-privilege list", () => {
    expect(validatePermissionList("")).toBe(true);
  });

  it("rejects invalid permission characters", () => {
    expect(validatePermissionList("orders read")).toBe(
      "Use letters, numbers, *, ., _, :, or - only.",
    );
  });
});
