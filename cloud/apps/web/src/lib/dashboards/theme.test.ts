import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PALETTES,
  PALETTE_KEYS,
  customFrom,
  dashboardThemeInputSchema,
  themeColors,
  themeCss,
  themeStyle,
} from "./theme";

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((start) => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

describe("dashboard theme", () => {
  it("keeps Default equal to today's --chart values", () => {
    expect(themeColors({ palette: "default", custom: null }, "light")[0]).toBe("#2a78d6");
    expect(themeColors({ palette: "default", custom: null }, "dark")[6]).toBe("#9085e9");
  });

  it("gives every curated preset eight distinct colours with contrast on the card", () => {
    for (const key of PALETTE_KEYS) {
      const palette = DASHBOARD_PALETTES[key];
      for (const [scheme, card] of [
        ["light", "#ffffff"],
        ["dark", "#161922"],
      ] as const) {
        expect(new Set(palette[scheme]).size).toBe(8);
        if (key === "default") continue;
        const minimum = key === "contrast" ? 4.5 : 3;
        for (const color of palette[scheme])
          expect(contrast(color, card), `${key} ${scheme} ${color}`).toBeGreaterThanOrEqual(
            minimum,
          );
      }
    }
  });

  it("accepts presets and custom colours, lower-casing hex", () => {
    expect(dashboardThemeInputSchema.parse({ palette: "ocean" })).toEqual({
      palette: "ocean",
      custom: null,
    });
    const parsed = dashboardThemeInputSchema.parse({
      palette: "custom",
      custom: { light: ["#ABCDEF"], dark: ["#123456", "#654321"] },
    });
    expect(parsed.custom?.light).toEqual(["#abcdef"]);
  });

  it("rejects anything but strict #rrggbb, unknown palettes and too many colours", () => {
    for (const color of ["red", "#abc", "#abcdefff", "#abcdeg", "#abcdef;}", " #abcdef"])
      expect(
        dashboardThemeInputSchema.safeParse({
          palette: "custom",
          custom: { light: [color], dark: ["#000000"] },
        }).success,
        color,
      ).toBe(false);
    expect(dashboardThemeInputSchema.safeParse({ palette: "neon" }).success).toBe(false);
    expect(dashboardThemeInputSchema.safeParse({ palette: "custom", custom: null }).success).toBe(
      false,
    );
    expect(
      dashboardThemeInputSchema.safeParse({
        palette: "custom",
        custom: { light: Array(9).fill("#000000"), dark: ["#000000"] },
      }).success,
    ).toBe(false);
  });

  it("overrides individual colours, falling back to Default", () => {
    const theme = { palette: "custom" as const, custom: { light: ["#111111"], dark: ["#eeeeee"] } };
    expect(themeStyle(theme, "light")).toMatchObject({
      "--chart-1": "#111111",
      "--chart-2": "#eb6834",
      "--chart-8": "#e34948",
    });
    expect(themeStyle(theme, "dark")["--chart-1"]).toBe("#eeeeee");
    expect(customFrom({ palette: "sunset", custom: null }).light).toEqual([
      ...DASHBOARD_PALETTES.sunset.light,
    ]);
  });

  it("writes a scoped stylesheet with a dark override for the screen, so print is light", () => {
    const css = themeCss({ palette: "forest", custom: null }, '[data-dashboard-theme="x"]');
    expect(css).toContain('[data-dashboard-theme="x"]{--chart-1:#2e7d32;');
    expect(css).toContain(
      '@media screen{:is(html.dark,html[data-theme="dark"]) [data-dashboard-theme="x"]{',
    );
    expect(css).toContain("--chart-1:#5cb860;");
  });
});
