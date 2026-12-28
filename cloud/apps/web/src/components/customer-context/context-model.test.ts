import { describe, expect, it } from "vitest";
import { ALL_CUSTOMERS, STARTERS, insertStarter, tenantLayer, tenantOf } from "./context-model";

describe("starters", () => {
  it("go on their own line after what's typed", () => {
    expect(insertStarter("", "Weeks start on Monday.")).toBe("Weeks start on Monday.");
    expect(insertStarter("One.\n\n", "Two.")).toBe("One.\nTwo.");
  });

  it("offer fiscal year, currency and naming for a customer", () => {
    expect(STARTERS.customer.map((starter) => starter.label)).toEqual(
      expect.arrayContaining(["Fiscal year", "Currency", "Naming"]),
    );
  });

  it("round-trip layer keys", () => {
    expect(tenantOf(tenantLayer("abc"))).toBe("abc");
    expect(tenantOf(ALL_CUSTOMERS)).toBeNull();
  });
});
