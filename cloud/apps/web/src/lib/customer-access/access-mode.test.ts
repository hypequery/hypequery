import { describe, expect, it } from "vitest";
import {
  CUSTOMER_ACCESS_MODES,
  CUSTOMER_ACCESS_MODE_LABELS,
  chosenAccessMode,
} from "./access-mode";

describe("customer access mode", () => {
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
