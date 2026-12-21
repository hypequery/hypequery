import type { CSSProperties } from "react";
import type { EmbedIcon, EmbedTheme } from "./embed-theme";

export type { EmbedTheme };

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** The inline variables a theme sets on the embed's root element. */
export function themeVariables(theme: EmbedTheme = {}): CSSProperties {
  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries(theme.colors ?? {})) {
    if (value) variables[`--hq-color-${kebab(name)}`] = value;
  }
  theme.chartPalette?.forEach((color, index) => {
    variables[`--hq-chart-${index + 1}`] = color;
  });
  for (const [name, value] of Object.entries(theme.radius ?? {})) {
    if (value) variables[`--hq-radius-${name}`] = value;
  }
  if (theme.fontFamily) variables["--hq-font-family"] = theme.fontFamily;
  if (theme.fontFamilyNumeric) variables["--hq-font-family-numeric"] = theme.fontFamilyNumeric;
  return variables as CSSProperties;
}

/** Eight distinct series colours; the CSS defaults mirror these. */
export const DEFAULT_CHART_SERIES = 8;

export type { EmbedIcon };

const ICON_URL =
  /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/|data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,])/i;

/**
 * The images to draw for an icon: `null` for hypequery's mark, `"none"` for no
 * mark. A value that isn't an accepted image URL falls back to hypequery's
 * mark rather than a broken image.
 */
export function iconSources(
  icon: unknown,
): { readonly light: string; readonly dark: string } | "none" | null {
  if (icon === "none") return "none";
  if (typeof icon === "string") return ICON_URL.test(icon) ? { light: icon, dark: icon } : null;
  if (icon && typeof icon === "object") {
    const { light, dark } = icon as { light?: unknown; dark?: unknown };
    if (
      typeof light === "string" &&
      typeof dark === "string" &&
      ICON_URL.test(light) &&
      ICON_URL.test(dark)
    ) {
      return { light, dark };
    }
  }
  return null;
}
