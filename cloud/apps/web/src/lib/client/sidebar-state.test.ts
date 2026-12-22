import { describe, expect, it } from "vitest";
import { normalizeSidebarWidth, resolveSidebarState } from "./sidebar-state";

describe("shared sidebar preferences", () => {
  it("uses the same collapsed preference with independent page widths", () => {
    expect(resolveSidebarState("true", "320", null)).toEqual({
      collapsed: true,
      width: 0,
      expandedWidth: 320,
    });
    expect(resolveSidebarState("true", "180", null)).toEqual({
      collapsed: true,
      width: 0,
      expandedWidth: 180,
    });
    expect(resolveSidebarState("false", "320", null).width).toBe(320);
    expect(resolveSidebarState("false", "180", null).width).toBe(180);
  });
  it("restores old collapsed preferences and remembered widths", () => {
    for (const saved of ["0", "28"])
      expect(resolveSidebarState(null, saved, "300")).toEqual({
        collapsed: true,
        width: 0,
        expandedWidth: 300,
      });
    expect(resolveSidebarState("false", "28", "300").width).toBe(300);
  });
  it("uses a stable default before hydration and tolerates invalid storage", () => {
    expect(resolveSidebarState(null, null, null)).toEqual({
      collapsed: false,
      width: 224,
      expandedWidth: 224,
    });
    expect(resolveSidebarState("invalid", "NaN", "Infinity").width).toBe(224);
    expect(resolveSidebarState("false", "0", "0").width).toBe(224);
  });
  it("clamps resized widths and collapses below the threshold", () => {
    expect(normalizeSidebarWidth(79)).toBe(0);
    expect(normalizeSidebarWidth(80)).toBe(160);
    expect(normalizeSidebarWidth(999)).toBe(400);
    expect(normalizeSidebarWidth(NaN)).toBe(224);
  });
});
