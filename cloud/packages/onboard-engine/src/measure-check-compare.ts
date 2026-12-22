import { ClickHouseConnectionError } from "./clickhouse-query";

type Decimal = { value: bigint; scale: number };

export function decimal(value: unknown): Decimal {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new Error("Unquoted or invalid numeric result.");
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!match || String(value).length > 512) throw new Error("Invalid numeric result.");
  const exponent = Number(match[4] ?? 0);
  if (Math.abs(exponent) > 308) throw new Error("Invalid numeric exponent.");
  let scale = (match[3]?.length ?? 0) - exponent;
  let coefficient = BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${match[3] ?? ""}`);
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { value: coefficient, scale };
}

/**
 * Float sums and averages depend on summation order, which differs between threads and
 * between a total and its per-partition subtotals. Exact column types keep zero tolerance.
 */
export function floatTolerance(type: string | undefined, aggregation: string) {
  if (aggregation !== "sum" && aggregation !== "avg") return 0;
  return /\bFloat32\b/.test(type ?? "") ? 1e-6 : /\bFloat64\b/.test(type ?? "") ? 1e-9 : 0;
}

/** Repeated rows cannot change these, so a join or unmerged version that repeats rows is harmless. */
export const DUPLICATE_SAFE = new Set(["min", "max", "countDistinct"]);

/** Ordered non-numeric values (dates, strings) agree only when identical. */
export function compareValues(
  primary: unknown,
  secondary: unknown,
  tolerance: number,
  text: boolean,
) {
  try {
    return difference(primary, secondary, tolerance);
  } catch (error) {
    if (!text || typeof primary !== "string" || typeof secondary !== "string") throw error;
    const equal = primary === secondary;
    return {
      equal,
      agrees: equal,
      difference: equal ? "0" : undefined,
      impactPercent: null,
    };
  }
}

export function difference(primary: unknown, secondary: unknown, tolerance = 0) {
  const a = decimal(primary),
    b = decimal(secondary);
  const scale = Math.max(a.scale, b.scale);
  const left = a.value * 10n ** BigInt(scale - a.scale);
  const right = b.value * 10n ** BigInt(scale - b.scale);
  const delta = right - left;
  const magnitude = delta < 0n ? -delta : delta;
  const denominator = left < 0n ? -left : left;
  const digits = magnitude.toString().padStart(scale + 1, "0");
  const text = `${delta < 0n ? "-" : ""}${scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits}`;
  const percent = denominator
    ? Number((magnitude * 1_000_000n) / denominator) / 10_000
    : delta === 0n
      ? 0
      : null;
  const absRight = right < 0n ? -right : right;
  const larger = Number(denominator > absRight ? denominator : absRight);
  return {
    equal: delta === 0n,
    agrees: delta === 0n || (tolerance > 0 && Number(magnitude) <= tolerance * larger),
    difference: text,
    impactPercent: percent !== null && Number.isFinite(percent) ? percent : null,
  };
}

/** ClickHouse codes for read, time, memory and set-size caps, plus the app's own deadline. */
const LIMIT_CODES = new Set([158, 159, 160, 191, 241, 307, 396]);

/** ClickHouse's max_rows_to_read refusal. */
export const TOO_MANY_ROWS = 158;

/** ClickHouse's exception code, from the HTTP header or a local "Code: N" message. */
export function exceptionCodeOf(error: unknown) {
  if (!(error instanceof Error)) return undefined;
  const code = (error as { exceptionCode?: unknown }).exceptionCode;
  if (typeof code === "number") return code;
  const local = /\bCode: (\d+)\b/.exec(error.message);
  return local ? Number(local[1]) : undefined;
}

export function isLimitError(error: unknown) {
  if (error instanceof Error && /exceeded its time budget/.test(error.message)) return true;
  const code = exceptionCodeOf(error);
  return code !== undefined && LIMIT_CODES.has(code);
}

/** The host dropped or refused the connection; not a time budget or an oversized answer. */
export const unreachableError = (error: unknown) =>
  error instanceof ClickHouseConnectionError &&
  error.kind === "connection" &&
  !/time budget|large response/.test(error.message);

/** What stopped a query, in a few words; ClickHouse's own message (it may hold data) is never kept. */
export function failureCause(error: unknown) {
  if (isLimitError(error)) return "it ran out of time or memory";
  if (unreachableError(error)) return "ClickHouse could not be reached";
  const code = exceptionCodeOf(error);
  return error instanceof ClickHouseConnectionError && code !== undefined
    ? `ClickHouse returned error ${code}`
    : "the query could not run";
}
