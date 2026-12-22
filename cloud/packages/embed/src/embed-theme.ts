/** Kept free of React, so the iframe entry's types need no `@types/react`. */
/**
 * The embed's whole look, as CSS variables (decision 0015 §8). Every visual
 * decision in the default components reads one of these, so a host can match
 * its product without replacing components. Anything omitted keeps the
 * neutral default for the chosen color scheme.
 */
export interface EmbedTheme {
  readonly colorScheme?: "light" | "dark";
  readonly colors?: Partial<{
    background: string;
    surface: string;
    surfaceMuted: string;
    /** The person's own messages. */
    bubble: string;
    border: string;
    /** Inputs and the composer. */
    borderStrong: string;
    text: string;
    textMuted: string;
    /** The faintest text, e.g. section labels. */
    textDim: string;
    accent: string;
    /** Selected and hovered rows; defaults to a tint of `accent`. */
    accentSoft: string;
    accentContrast: string;
    positive: string;
    negative: string;
    warning: string;
  }>;
  /** Categorical series colours, in order. */
  readonly chartPalette?: readonly string[];
  readonly radius?: Partial<{ sm: string; md: string; lg: string }>;
  readonly fontFamily?: string;
  /** For numbers; tabular figures are applied either way. */
  readonly fontFamilyNumeric?: string;
  readonly density?: "compact" | "comfortable";
  /**
   * The assistant's mark, shown on the empty chat and beside each reply.
   * Omitted: hypequery's mark. One image for both schemes, a pair drawn on
   * the light and dark background, or `"none"` to show no mark.
   * An image is an `https:` URL on one of the project's allowed origins (the
   * hosted embed allows nothing else) or a `data:image/` URL.
   */
  readonly icon?: EmbedIcon;
}

/** See {@link EmbedTheme.icon}. */
export type EmbedIcon = string | { readonly light: string; readonly dark: string } | "none";
