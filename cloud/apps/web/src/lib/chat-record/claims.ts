import type { Claim } from "./model";

/** One query's result as the turn saw it, held in memory only for matching. */
export type ClaimSource = {
  readonly answerId: string;
  /** The columns that identify a row (the query's dimensions, and `period` with `by`). */
  readonly keyColumns: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
};

const MULTIPLIERS: Readonly<Record<string, number>> = {
  k: 1e3,
  K: 1e3,
  m: 1e6,
  M: 1e6,
  mn: 1e6,
  bn: 1e9,
  B: 1e9,
};

/**
 * A number as prose writes it: an optional currency sign, digits with
 * thousands separators and decimals, then an optional scale (k, M, bn) or %.
 * A date (2026-11-22) or time (14:02) is not a claim.
 */
const NUMBER =
  /(?<![\w.:-])([£$€¥])?\s?(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(?:\s?(bn|mn|[kKmMB])\b|\s?(%))?(?![\w:]|-\d)/g;

/** A four-digit year on its own ("in 2026") is a time reference, not a figure. */
const isYear = (digits: string, sign?: string, scale?: string, percent?: string) =>
  !sign && !scale && !percent && /^(19|20)\d{2}$/.test(digits);

type Found = {
  readonly text: string;
  readonly value: number;
  /** Half a unit of the last digit shown, in the claim's own scale: how far a cell may be. */
  readonly tolerance: number;
  readonly percent: boolean;
};

export function numbersIn(text: string): Found[] {
  const found: Found[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const [whole, sign, digits, scale, percent] = match;
    if (!digits || isYear(digits, sign, scale, percent)) continue;
    const plain = digits.replaceAll(",", "");
    const decimals = plain.includes(".") ? plain.split(".")[1]!.length : 0;
    const multiplier = scale ? (MULTIPLIERS[scale] ?? 1) : 1;
    const value = Number(plain) * multiplier;
    if (!Number.isFinite(value)) continue;
    found.push({
      text: whole.trim(),
      value,
      tolerance: 0.5 * 10 ** -decimals * multiplier,
      percent: Boolean(percent),
    });
  }
  return found;
}

const numeric = (cell: unknown): number | null => {
  if (typeof cell === "number" && Number.isFinite(cell)) return cell;
  if (typeof cell === "string" && cell.trim() !== "" && Number.isFinite(Number(cell)))
    return Number(cell);
  return null;
};

/** Whether a cell rounds to the claim as written; a percentage may be a fraction in the cell. */
function close(claim: Found, cell: number) {
  const within = (candidate: number) =>
    Math.abs(Math.abs(candidate) - Math.abs(claim.value)) <=
    claim.tolerance + Math.abs(claim.value) * 1e-9;
  return within(cell) || (claim.percent && within(cell * 100));
}

/**
 * Each number in the reply, matched to the result cell it came from, or
 * marked unmatched. The cheap version of "where did this number come from":
 * an unmatched number is recorded, never acted on. Matching is within the
 * rounding the reply shows (£1.24M matches 1,236,500), on measure columns,
 * first answer first.
 */
export function matchClaims(replyText: string, sources: readonly ClaimSource[]) {
  const claims: Claim[] = [];
  for (const found of numbersIn(replyText)) {
    let match: Claim["match"];
    search: for (const source of sources) {
      const keys = new Set(source.keyColumns);
      for (const row of source.rows) {
        for (const [column, cell] of Object.entries(row)) {
          if (keys.has(column)) continue;
          const value = numeric(cell);
          if (value === null || !close(found, value)) continue;
          match = {
            answerId: source.answerId,
            column,
            rowKey: Object.fromEntries(
              source.keyColumns.filter((key) => key in row).map((key) => [key, row[key]]),
            ),
            value: cell,
          };
          break search;
        }
      }
    }
    claims.push({ text: found.text, value: found.value, ...(match ? { match } : {}) });
  }
  return { claims, unmatched: claims.filter((claim) => !claim.match).length };
}
