import { z } from "zod";

/**
 * The project's dashboard theme: one palette for every dashboard in
 * the project, applied as the `--chart-1` … `--chart-8` series colours
 * the charts already read. Pure: shared by the API, the pages and the browser.
 */

export const CHART_SERIES = 8;
export type ColorScheme = "light" | "dark";
type Palette = { readonly name: string; readonly light: string[]; readonly dark: string[] };

/**
 * Curated presets. Light values are checked against the light card (#ffffff)
 * and dark values against the dark card (#161922); see theme.test.ts.
 */
export const DASHBOARD_PALETTES = {
  // Today's `--chart-n` values in globals.css.
  default: {
    name: "Default",
    light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
    dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"],
  },
  ocean: {
    name: "Ocean",
    light: ["#1d6fb8", "#0e8a9e", "#2a9d8f", "#4f5fd1", "#0b4f7c", "#3b8fd4", "#6c5fc7", "#147d6f"],
    dark: ["#5aa7f0", "#2fbfd6", "#3cc2b0", "#8c96f2", "#7fb8e8", "#62b0f5", "#a99ef0", "#3fbf9f"],
  },
  forest: {
    name: "Forest",
    light: ["#2e7d32", "#7c8f1a", "#a0582d", "#3f8f6b", "#a8790e", "#5b6e3a", "#8c6d46", "#1e6b55"],
    dark: ["#5cb860", "#a8c03a", "#d4875a", "#5cc298", "#d9a43a", "#93ab65", "#c4a27a", "#4dbb98"],
  },
  sunset: {
    name: "Sunset",
    light: ["#c9384f", "#d9661f", "#b98012", "#b8336a", "#8e3b8a", "#e0603a", "#a6425e", "#6a2c70"],
    dark: ["#f06b80", "#f58c4a", "#e8b13c", "#ee6aa0", "#c77dc4", "#ff8a63", "#e07a96", "#b07ad0"],
  },
  monochrome: {
    name: "Monochrome",
    light: ["#1e2160", "#3a3f8c", "#5a60b0", "#7c82c8", "#2c3075", "#4b51a0", "#6d72bd", "#5f65a8"],
    dark: ["#e0e4ff", "#c7cefd", "#a5b4fc", "#8b95f0", "#d3d8fe", "#b6c0fc", "#9aa4f5", "#7f88e6"],
  },
  contrast: {
    name: "High contrast",
    light: ["#0057b8", "#c2410c", "#047857", "#9d174d", "#6d28d9", "#a16207", "#0e7490", "#1f2937"],
    dark: ["#60a5fa", "#fb923c", "#34d399", "#f472b6", "#c4b5fd", "#facc15", "#22d3ee", "#e5e7eb"],
  },
} as const satisfies Record<string, Palette>;

export type PaletteKey = keyof typeof DASHBOARD_PALETTES;
export const PALETTE_KEYS = Object.keys(DASHBOARD_PALETTES) as PaletteKey[];

/** Strictly `#rrggbb`, stored lower-case: the value is written into a `<style>` block. */
export const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #2a78d6.")
  .transform((value) => value.toLowerCase());

const seriesSchema = z.array(hexColorSchema).min(1).max(CHART_SERIES);

/** Custom colours; series past the end of either list fall back to Default. */
export const customColorsSchema = z.object({ light: seriesSchema, dark: seriesSchema }).strict();
export type CustomColors = z.infer<typeof customColorsSchema>;

export const dashboardThemeInputSchema = z
  .object({
    palette: z.enum([...PALETTE_KEYS, "custom"] as [PaletteKey, ...PaletteKey[], "custom"]),
    custom: customColorsSchema.nullable().default(null),
  })
  .strict()
  .refine((theme) => theme.palette !== "custom" || theme.custom !== null, {
    message: "Choose the custom colours.",
    path: ["custom"],
  });
export type DashboardThemeInput = z.infer<typeof dashboardThemeInputSchema>;

/** The theme as stored and sent: revision 0 means it was never saved. */
export type DashboardTheme = DashboardThemeInput & {
  readonly revision: number;
  readonly updatedBy: { readonly id: string; readonly name: string } | null;
  readonly updatedAt: string | null;
};

export const DEFAULT_DASHBOARD_THEME: DashboardTheme = {
  palette: "default",
  custom: null,
  revision: 0,
  updatedBy: null,
  updatedAt: null,
};

/** The eight series colours for a scheme. */
export function themeColors(theme: DashboardThemeInput, scheme: ColorScheme): string[] {
  const fallback = DASHBOARD_PALETTES.default[scheme];
  if (theme.palette === "custom")
    return fallback.map((color, index) => theme.custom?.[scheme][index] ?? color);
  return [...(DASHBOARD_PALETTES[theme.palette] ?? DASHBOARD_PALETTES.default)[scheme]];
}

/** CSS custom properties for `--chart-1` … `--chart-8`, usable as a React `style`. */
export function themeStyle(theme: DashboardThemeInput, scheme: ColorScheme) {
  return Object.fromEntries(
    themeColors(theme, scheme).map((color, index) => [`--chart-${index + 1}`, color]),
  ) as Record<`--chart-${number}`, string>;
}

/** Whether the theme is today's built-in palette, so nothing needs overriding. */
export function isDefaultTheme(theme: DashboardThemeInput) {
  return theme.palette === "default";
}

/**
 * A stylesheet setting the series colours under `selector`, with the dark
 * values where the app's dark theme is on (`html.dark` or `data-theme`, as in
 * globals.css). Dark is for the screen: a dashboard prints light. Colours are re-validated so nothing but `#rrggbb` is written.
 */
export function themeCss(theme: DashboardThemeInput, selector: string) {
  const block = (scheme: ColorScheme) =>
    themeColors(theme, scheme)
      .map((color, index) =>
        hexColorSchema.safeParse(color).success
          ? color
          : DASHBOARD_PALETTES.default[scheme][index]!,
      )
      .map((color, index) => `--chart-${index + 1}:${color};`)
      .join("");
  return (
    `${selector}{${block("light")}}` +
    `@media screen{:is(html.dark,html[data-theme="dark"]) ${selector}{${block("dark")}}}`
  );
}

/** Custom colours seeded from a palette, for editing. */
export function customFrom(theme: DashboardThemeInput): CustomColors {
  return { light: themeColors(theme, "light"), dark: themeColors(theme, "dark") };
}
