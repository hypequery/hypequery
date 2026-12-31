import { dateToParameter } from './date-literal.js';

/** A value's server-side parameter form, or `null` when it is SQL `NULL`. */
export type InferredParameter = { type: string; value: unknown } | null;

const UNSIGNED_RANGES: Array<[bigint, string]> = [
  [255n, 'UInt8'],
  [65535n, 'UInt16'],
  [4294967295n, 'UInt32'],
  [(1n << 64n) - 1n, 'UInt64'],
  [(1n << 128n) - 1n, 'UInt128'],
  [(1n << 256n) - 1n, 'UInt256'],
];

const SIGNED_RANGES: Array<[bigint, string]> = [
  [-128n, 'Int8'],
  [-32768n, 'Int16'],
  [-2147483648n, 'Int32'],
  [-(1n << 63n), 'Int64'],
  [-(1n << 127n), 'Int128'],
  [-(1n << 255n), 'Int256'],
];

/**
 * The ClickHouse type the server's parser gives the same integer written as a
 * literal: the narrowest unsigned type for non-negative values, the narrowest
 * signed type otherwise. Matching it keeps bound and rendered SQL equivalent,
 * including which comparisons ClickHouse accepts.
 */
function integerType(value: bigint): string {
  const ranges = value >= 0n ? UNSIGNED_RANGES : SIGNED_RANGES;
  for (const [bound, type] of ranges) {
    if (value >= 0n ? value <= bound : value >= bound) return type;
  }
  throw new Error(`Cannot bind integer ${value} as a ClickHouse parameter: it is outside the 256-bit range.`);
}

/** The narrowest integer type that holds both ends of a range, if there is one. */
export function integerTypeForRange(min: bigint, max: bigint): string | undefined {
  if (min >= 0n) return integerType(max);
  // A signed type with lower bound -N holds up to N - 1.
  return SIGNED_RANGES.find(([bound]) => min >= bound && max <= -bound - 1n)?.[1];
}

/**
 * Chooses the ClickHouse type for a value bound in place of the literal
 * `escapeValue` would render, so the two forms run the same way:
 *
 * - integers get the literal's own type (`42` → `UInt8`, `-1` → `Int8`);
 * - other finite numbers are `Float64`; booleans are `Bool`; strings `String`;
 * - a `Date` is a UTC `DateTime` (whole seconds) or `DateTime64(3)`, as text;
 * - arrays and objects are their JSON text as a `String`, as before;
 * - `null` is returned as `null` so the caller can write `NULL`.
 */
export function inferParameter(value: unknown): InferredParameter {
  if (value === null) return null;
  if (typeof value === 'boolean') return { type: 'Bool', value };
  if (typeof value === 'string') return { type: 'String', value };
  if (typeof value === 'bigint') return { type: integerType(value), value: value.toString() };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot bind a non-finite number as a SQL parameter');
    }
    // Below 1e21 an integral number prints without an exponent, which is what
    // the rendered literal relied on.
    if (Number.isInteger(value) && Math.abs(value) < 1e21) {
      if (Number.isSafeInteger(value)) return { type: integerType(BigInt(value)), value };
      // Bind the digits the rendered literal sends (`String(2 ** 60)` is
      // 1152921504606847000), not the double's exact expansion, so a filter
      // matches the same rows in both binding modes.
      const text = String(value);
      return { type: integerType(BigInt(text)), value: text };
    }
    return { type: 'Float64', value };
  }
  if (value instanceof Date) {
    const { type, text } = dateToParameter(value);
    return { type, value: text };
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error(`Cannot bind ${typeof value} as a SQL parameter`);
  }
  return { type: 'String', value: serialized };
}
