/**
 * ClickHouse `round(x, n)`: floats scale by 10^n, round half to even and
 * scale back; exact types round half away from zero, negative places
 * included. Postgres `ROUND(double precision)` rounds half to even (`rint`)
 * and `ROUND(numeric, n)` rounds half away from zero.
 *
 * The result keeps the input's type. The float arm multiplies by a `numeric`
 * scale, which Postgres resolves to `double precision` for a float input and
 * to `numeric` for an exact one, so the CASE is a float only when the input
 * is. A round of an earlier round, written inline or through another derived
 * measure, therefore still sees a float and rounds ties to even, and exact
 * totals never pass through a float.
 */
const MAX_PLACES = 300;

export function roundSql(value: string, digits: string | undefined): string {
  const places = Number(digits ?? 0);
  // Exact values round at any precision; the bound only keeps the float arm's
  // 10^places scale inside double precision's range.
  if (!Number.isSafeInteger(places) || Math.abs(places) > MAX_PLACES) {
    throw new Error(`Formula round() needs an integer number of decimal places between -${MAX_PLACES} and ${MAX_PLACES}.`);
  }
  const floatTest = `pg_typeof(${value}) IN ('real'::regtype, 'double precision'::regtype)`;
  const scale = `CAST(1e${Math.abs(places)} AS numeric)`;
  const roundedFloat = places >= 0 ? `(ROUND(${value} * ${scale}) / ${scale})` : `(ROUND(${value} / ${scale}) * ${scale})`;
  return `(CASE WHEN ${floatTest} THEN ${roundedFloat} ELSE ROUND(CAST(${value} AS numeric), ${places}) END)`;
}
