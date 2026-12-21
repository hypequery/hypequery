/**
 * The float test behind each SQL `roundSql` returned, so a round applied to a
 * round's own result still rounds as the original input's type. The result
 * is always `numeric` (one CASE has one type), which would otherwise send a
 * float through numeric rounding the second time. Bounded: entries are only
 * needed while one formula compiles.
 */
const floatTests = new Map<string, string>();
const MAX_TRACKED = 256;

function remember(sql: string, floatTest: string): void {
  if (floatTests.size >= MAX_TRACKED) floatTests.delete(floatTests.keys().next().value!);
  floatTests.set(sql, floatTest);
}

/**
 * ClickHouse `round(x, n)` on a float: scale by 10^n, round half to even,
 * scale back. Exact types use numeric rounding, including negative places.
 * Postgres `ROUND(double precision)` rounds half to even too (`rint`);
 * `ROUND(numeric, n)` rounds half away from zero, as ClickHouse does for
 * integers and decimals.
 */
export function roundSql(value: string, digits: string | undefined): string {
  const places = Number(digits ?? 0);
  if (!Number.isSafeInteger(places) || Math.abs(places) > 15) {
    throw new Error('Formula round() needs an integer number of decimal places between -15 and 15.');
  }
  const floatTest = floatTests.get(value)
    ?? `pg_typeof(${value}) IN ('real'::regtype, 'double precision'::regtype)`;
  const float = `CAST(${value} AS double precision)`;
  const scale = `CAST(1e${Math.abs(places)} AS double precision)`;
  const roundedFloat = places >= 0 ? `(ROUND(${float} * ${scale}) / ${scale})` : `(ROUND(${float} / ${scale}) * ${scale})`;
  // Keep the CASE result numeric so the float arm cannot coerce exact totals.
  const sql = `(CASE WHEN ${floatTest} THEN CAST(${roundedFloat} AS numeric) ELSE ROUND(CAST(${value} AS numeric), ${places}) END)`;
  remember(sql, floatTest);
  return sql;
}
