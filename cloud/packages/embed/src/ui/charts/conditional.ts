import type { ColumnRule, Row, Tone } from "../../protocol";
import { numeric } from "./data";

/**
 * Table cells coloured by their value (AN-V2): a colour scale from a
 * column's lowest to its highest value, thresholds that give a tone, or a
 * change's sign in green and red. Pure, so the rules are tested apart from
 * the table; a cell with no value is never coloured.
 */

/** A column's lowest and highest values, for its colour scale. */
export type ColumnRange = { readonly low: number; readonly high: number };

export function columnRange(rows: readonly Row[], column: string): ColumnRange | null {
  const values = rows.map((row) => numeric(row[column])).filter((value) => value !== null);
  if (!values.length) return null;
  return { low: Math.min(...values), high: Math.max(...values) };
}

/** How a cell is painted: a tone (text, and a soft background for thresholds), or a scale's shade 0–1. */
export type CellPaint = {
  readonly tone?: Tone;
  /** Whether the tone fills the cell, as thresholds do; a change's sign colours only its text. */
  readonly fill?: boolean;
  readonly shade?: number;
};

const MEETS = {
  gt: (value: number, bound: number) => value > bound,
  gte: (value: number, bound: number) => value >= bound,
  lt: (value: number, bound: number) => value < bound,
  lte: (value: number, bound: number) => value <= bound,
  eq: (value: number, bound: number) => value === bound,
} as const;

export function cellPaint(
  rule: ColumnRule | undefined,
  raw: unknown,
  range: ColumnRange | null | undefined,
): CellPaint | null {
  const value = numeric(raw);
  if (!rule || value === null) return null;
  if (rule.kind === "delta") {
    if (value === 0) return null;
    const up = value > 0 !== Boolean(rule.invert);
    return { tone: up ? "positive" : "negative" };
  }
  if (rule.kind === "threshold") {
    const met = rule.rules.find((entry) => MEETS[entry.operator](value, entry.value));
    return met ? { tone: met.tone, fill: true } : null;
  }
  if (!range) return null;
  const span = range.high - range.low;
  const share = span === 0 ? 1 : (value - range.low) / span;
  return { shade: rule.reverse ? 1 - share : share };
}

/** The classes a tone paints with: the theme's success, destructive and draft colours. */
export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  positive: "text-success",
  negative: "text-destructive",
  warning: "text-draft",
};
export const TONE_FILL: Readonly<Record<Tone, string>> = {
  positive: "bg-success-soft",
  negative: "bg-destructive/10",
  warning: "bg-draft-soft",
};

/** A scale's shade as a background: the first chart colour, from faint to a third strength. */
export const shadeBackground = (shade: number) =>
  `color-mix(in srgb, var(--chart-1) ${Math.round(4 + shade * 28)}%, transparent)`;
