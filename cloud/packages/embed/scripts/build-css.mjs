/**
 * Builds dist/styles.css: the theme (src/styles.css) and the shared chat
 * components' Tailwind utilities, charts included.
 *
 * The utilities are compiled without Tailwind's preflight, with the design
 * tokens the components use (bg-card, text-muted-foreground…) read from the
 * embed's --hq-* variables, and then scoped: every selector is prefixed with
 * .hq-embed and Tailwind's own variables move from :root onto .hq-embed. So
 * nothing reaches the host page, and a host that uses Tailwind itself keeps
 * its own classes and variables.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/postcss";
import { transform } from "lightningcss";
import postcss from "postcss";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCOPE = "hq-embed";

/** The shared components' tokens, as the embed's theme variables. */
const UTILITIES = `
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/utilities.css" layer(utilities);
@source "./";
/* Dark follows the embed's colour scheme (EmbedTheme), not the browser's. */
@custom-variant dark (&:where([data-scheme="dark"], [data-scheme="dark"] *));

/* The type scale the app uses too. */
@import "./ui/type-scale.css";
@import "./ui/code-colors.css";

@theme inline {
  --color-background: var(--hq-color-background);
  --color-foreground: var(--hq-color-text);
  --color-card: var(--hq-color-surface);
  --color-card-foreground: var(--hq-color-text);
  --color-popover: var(--hq-color-surface);
  --color-popover-foreground: var(--hq-color-text);
  --color-bg: var(--hq-color-background);
  --color-bg-alt: var(--hq-color-surface-muted);
  --color-bubble: var(--hq-color-bubble);
  --color-border: var(--hq-color-border);
  --color-border-strong: var(--hq-color-border-strong);
  --color-input: var(--hq-color-border-strong);
  --color-text: var(--hq-color-text);
  --color-muted: var(--hq-color-surface-muted);
  --color-muted-foreground: var(--hq-color-text-muted);
  --color-text-muted: var(--hq-color-text-muted);
  --color-text-dim: var(--hq-color-text-dim);
  --color-primary: var(--hq-color-accent);
  --color-primary-foreground: var(--hq-color-accent-contrast);
  --color-secondary: var(--hq-color-surface-muted);
  --color-secondary-foreground: var(--hq-color-text);
  --color-accent: var(--hq-color-accent);
  --color-accent-soft: var(--hq-color-accent-soft);
  --color-accent-foreground: var(--hq-color-text);
  --color-ring: var(--hq-color-accent);
  --color-destructive: var(--hq-color-negative);
  --color-destructive-foreground: #ffffff;
  --color-success: var(--hq-color-positive);
  --color-success-soft: color-mix(in srgb, var(--hq-color-positive) 12%, transparent);
  --color-draft: var(--hq-color-warning);
  /* Behind dialogs; the same ink in light and dark, as in the app. */
  --color-overlay: #0c0e14;
  --color-bg-code: #0c0e14;
  --color-draft-soft: color-mix(in srgb, var(--hq-color-warning) 8%, transparent);
  --font-sans: var(--hq-font-family);
  --font-mono: var(--hq-font-family-numeric);
  --font-code: ui-monospace, SFMono-Regular, Menlo, monospace;
  --radius-sm: var(--hq-radius-sm);
  --radius-md: var(--hq-radius-md);
  --radius-lg: var(--hq-radius-lg);
}

`;

const scoped = (selector) =>
  selector.length === 1 && selector[0].type === "pseudo-class" && selector[0].kind === "root"
    ? [{ type: "class", name: SCOPE }]
    : [{ type: "class", name: SCOPE }, { type: "combinator", value: "descendant" }, ...selector];

const { css: compiled } = await postcss([tailwind({ base: path.join(root, "src") })]).process(
  UTILITIES,
  { from: path.join(root, "src", "utilities.css") },
);
const { code: utilities } = transform({
  filename: "utilities.css",
  code: Buffer.from(compiled),
  visitor: {
    Selector: (selector) =>
      // :root and :host carry Tailwind's variables; anything else is a utility.
      selector[0]?.type === "pseudo-class" && ["root", "host"].includes(selector[0].kind)
        ? [{ type: "class", name: SCOPE }]
        : scoped(selector),
  },
});

const theme = await readFile(path.join(root, "src", "styles.css"), "utf8");
// Keyframes and motion classes: the class names are hq- prefixed, so they stay as written.
const motion = await readFile(path.join(root, "src", "ui", "motion.css"), "utf8");
await mkdir(path.join(root, "dist"), { recursive: true });
await writeFile(
  path.join(root, "dist", "styles.css"),
  `${theme}\n${motion}\n/* The shared chat components, scoped to .${SCOPE}. */\n${utilities}`,
);
console.log(
  `dist/styles.css: ${Math.round((theme.length + motion.length + utilities.length) / 1024)} kB`,
);
