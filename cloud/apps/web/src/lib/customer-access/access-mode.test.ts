import { describe, expect, it } from "vitest";
import {
  CUSTOMER_ACCESS_MODES,
  CUSTOMER_ACCESS_MODE_LABELS,
  chosenAccessMode,
  customerAccessDone,
} from "./access-mode";

describe("customer access mode", () => {
  it("is done once step 1 is settled and a mode is chosen", () => {
    expect(customerAccessDone({ mode: null, scopeSettled: true })).toBe(false);
    expect(customerAccessDone({ mode: "jwt", scopeSettled: false })).toBe(false);
    expect(customerAccessDone({ mode: "jwt", scopeSettled: true })).toBe(true);
  });

  it("reads the old internal-only skip as no mode chosen", () => {
    expect(chosenAccessMode("internal")).toBeNull();
    expect(chosenAccessMode(null)).toBeNull();
    expect(chosenAccessMode("minted")).toBe("minted");
  });

  it("labels every mode", () => {
    for (const mode of CUSTOMER_ACCESS_MODES) {
      expect(CUSTOMER_ACCESS_MODE_LABELS[mode].title.length).toBeGreaterThan(0);
    }
  });
});
