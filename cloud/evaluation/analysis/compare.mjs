/**
 * Pure pieces of the analysis eval: the date context questions are written
 * against, row comparison, and the per-class summary.
 */

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m, d));

/**
 * Date bounds as `YYYY-MM-DD` strings (UTC), anchored on `asOf` so a run is
 * reproducible. Weeks start on Sunday, as ClickHouse's `toStartOfWeek` does.
 */
export function dateContext(asOf = new Date()) {
  const y = asOf.getUTCFullYear();
  const m = asOf.getUTCMonth();
  const today = utc(y, m, asOf.getUTCDate());
  const weekStart = utc(y, m, asOf.getUTCDate() - today.getUTCDay());
  const quarter = Math.floor(m / 3) * 3;
  return {
    asOf: ymd(today),
    today: ymd(today),
    daysAgo: (n) => ymd(utc(y, m, today.getUTCDate() - n)),
    weekStart: ymd(weekStart),
    weeksAgo: (n) => ymd(utc(y, m, asOf.getUTCDate() - today.getUTCDay() - 7 * n)),
    monthStart: ymd(utc(y, m, 1)),
    monthsAgo: (n) => ymd(utc(y, m - n, 1)),
    quarterStart: (k) => ymd(utc(y, quarter + 3 * k, 1)),
    yearStart: ymd(utc(y, 0, 1)),
  };
}

/** A key cell as text: dates and date-times compare by their `YYYY-MM-DD…` prefix. */
function keyText(value) {
  if (value === null || value === undefined) return "∅";
  const text = String(value);
  const date = /^(\d{4}-\d{2}-\d{2})(?:[T ]00:00:00(?:\.0+)?(?:Z|[+-]00:?00)?)?$/.exec(text);
  return date ? date[1] : text;
}

function numberOf(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : NaN;
}

function close(a, b, tolerance) {
  if (a === null || b === null) return a === b;
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= tolerance * scale;
}

/**
 * Compares the returned rows with the oracle's. Rows match by `keys`; the
 * compared columns are `columns` (default: every oracle column that isn't a
 * key). Extra columns in the actual rows are ignored. With `zeroFilled`, a
 * returned row the oracle lacks passes when all its compared values are 0 or
 * null (a gap-filled period). `nullEqualsZero` columns treat null and 0 alike
 * (an unmatched previous period). Duplicate keys on either side are reported.
 * Returns the first few differences, never row values beyond them.
 */
export function compareRows(
  expected,
  actual,
  { keys, columns, tolerance = 0, zeroFilled = false, nullEqualsZero = [] } = {},
) {
  const compared =
    columns ?? Object.keys(expected[0] ?? {}).filter((column) => !keys.includes(column));
  const differences = [];
  const index = (rows, side) => {
    const map = new Map();
    for (const row of rows) {
      const key = keys.map((name) => keyText(row[name])).join("\u0000");
      if (map.has(key)) differences.push({ key, problem: `duplicate key in ${side} rows` });
      map.set(key, row);
    }
    return map;
  };
  const want = index(expected, "expected");
  const got = index(actual, "actual");
  const asZero = new Set(nullEqualsZero);
  for (const [key, row] of want) {
    const other = got.get(key);
    if (!other) {
      differences.push({ key, problem: "missing" });
      continue;
    }
    for (const column of compared) {
      if (!(column in other)) {
        differences.push({ key, column, problem: "column missing" });
        continue;
      }
      let a = numberOf(row[column]);
      let b = numberOf(other[column]);
      if (asZero.has(column)) {
        a ??= 0;
        b ??= 0;
      }
      if (!close(a, b, tolerance))
        differences.push({ key, column, expected: row[column], actual: other[column] });
    }
  }
  for (const [key, row] of got) {
    if (want.has(key)) continue;
    const empty = compared.every((column) => (numberOf(row[column]) ?? 0) === 0);
    if (!(zeroFilled && empty)) differences.push({ key, problem: "unexpected" });
  }
  return {
    passed: differences.length === 0,
    differences: differences.slice(0, 10),
    total: differences.length,
  };
}

/**
 * Outcomes per question: `pass`, `fail` (ran, wrong rows), `unsupported`
 * (refused, as the question's own `unsupported` says it would be), `error`
 * (the harness or oracle broke), `skipped` (assistant-only, or no oracle yet).
 */
const SCORED = new Set(["pass", "fail", "unsupported", "error"]);

/** Whether a run should exit with an error: a wrong answer, or a broken harness or oracle. */
export const hasFailures = (results) =>
  results.some((result) => result.outcome === "fail" || result.outcome === "error");

export function summarize(results, classes) {
  const byClass = Object.keys(classes).map((id) => {
    const rows = results.filter((result) => result.class === id);
    const count = (outcome) => rows.filter((row) => row.outcome === outcome).length;
    const scored = rows.filter((row) => SCORED.has(row.outcome)).length;
    return {
      class: id,
      label: classes[id],
      questions: rows.length,
      pass: count("pass"),
      fail: count("fail"),
      unsupported: count("unsupported"),
      error: count("error"),
      skipped: count("skipped"),
      score: scored === 0 ? null : count("pass") / scored,
    };
  });
  const scored = results.filter((row) => SCORED.has(row.outcome));
  return {
    byClass,
    pass: scored.filter((row) => row.outcome === "pass").length,
    scored: scored.length,
  };
}

export function toMarkdown(summary, results, { asOf, mode }) {
  const pct = (score) => (score === null ? "—" : `${Math.round(score * 100)}%`);
  const lines = [
    "# Analysis evals",
    "",
    `As of ${asOf}, mode \`${mode}\`. ${summary.pass} of ${summary.scored} scored questions pass.`,
    "",
    "| Class | Questions | Pass | Fail | Unsupported | Error | Skipped | Score |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summary.byClass.map(
      (row) =>
        `| ${row.label} | ${row.questions} | ${row.pass} | ${row.fail} | ${row.unsupported} | ${row.error} | ${row.skipped} | ${pct(row.score)} |`,
    ),
    "",
    "| Question | Outcome | Detail |",
    "| --- | --- | --- |",
    ...results.map(
      (row) =>
        `| ${row.id} | ${row.outcome} | ${String(row.detail ?? "")
          .replaceAll("|", "\\|")
          .replaceAll("\n", " ")} |`,
    ),
    "",
  ];
  return lines.join("\n");
}
