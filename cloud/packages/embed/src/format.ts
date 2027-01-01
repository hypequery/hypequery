import type { ValueFormat } from "./protocol";

/**
 * A value that rounds to zero reads "0", never "-0" (an axis tick at -1e-17,
 * say). `signDisplay: "negative"` is ES2023; this package's TypeScript lib
 * predates it, though every browser we support has it.
 */
const NO_NEGATIVE_ZERO = { signDisplay: "negative" } as unknown as Pick<
  Intl.NumberFormatOptions,
  "signDisplay"
>;

/** A change reads with its sign: "+12.5%", "-$40", and 0 without one. */
const signOf = (format?: ValueFormat): Pick<Intl.NumberFormatOptions, "signDisplay"> =>
  format?.signed ? { signDisplay: "exceptZero" } : NO_NEGATIVE_ZERO;

/** A cell or KPI value for display. Numbers use the format, then locale grouping. */
export function formatValue(value: unknown, format?: ValueFormat, locale?: string): string {
  if (value === null || value === undefined) return "–";
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== "" && !Number.isNaN(Number(value))
        ? Number(value)
        : null;
  if (number === null) return String(value);
  const digits = format?.decimals;
  if (format?.compact && Math.abs(number) >= 1000 && format.kind !== "percent")
    return new Intl.NumberFormat(locale, {
      ...signOf(format),
      notation: "compact",
      maximumFractionDigits: digits ?? 1,
      ...(format.kind === "currency" && format.currency
        ? { style: "currency", currencyDisplay: "narrowSymbol", currency: format.currency }
        : {}),
    }).format(number);
  if (format?.kind === "currency" && format.currency) {
    return new Intl.NumberFormat(locale, {
      ...signOf(format),
      style: "currency",
      currencyDisplay: "narrowSymbol",
      currency: format.currency,
      ...(digits === undefined
        ? {}
        : { minimumFractionDigits: digits, maximumFractionDigits: digits }),
    }).format(number);
  }
  if (format?.kind === "percent") {
    return new Intl.NumberFormat(locale, {
      ...signOf(format),
      style: "percent",
      maximumFractionDigits: digits ?? 1,
      minimumFractionDigits: digits ?? 0,
    }).format(number);
  }
  return new Intl.NumberFormat(locale, {
    ...signOf(format),
    maximumFractionDigits: digits ?? (Math.abs(number) >= 100 ? 0 : 2),
    ...(digits === undefined ? {} : { minimumFractionDigits: digits }),
  }).format(number);
}

/** Whether a column holds numbers, for alignment and axes. */
export function isNumericColumn(
  rows: readonly Readonly<Record<string, unknown>>[],
  column: string,
): boolean {
  return (
    rows.length > 0 &&
    rows.every(
      (row) =>
        row[column] === null ||
        typeof row[column] === "number" ||
        (typeof row[column] === "string" &&
          row[column] !== "" &&
          !Number.isNaN(Number(row[column]))),
    )
  );
}

/** A label for a period or category value. */
export function formatLabel(value: unknown, locale?: string): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    const date = utcDate(value);
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(date);
    }
  }
  if (value === "") return "(none)";
  return value === null || value === undefined ? "–" : String(value);
}

/**
 * An axis tick: compact and rounded ("$17M", "1.2K", "45%"), so a value axis
 * reads at a glance. Exact values are in the tooltip and the table.
 */
export function formatAxis(value: unknown, format?: ValueFormat, locale?: string): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return String(value ?? "");
  if (format?.kind === "percent")
    return new Intl.NumberFormat(locale, {
      style: "percent",
      maximumFractionDigits: 0,
      ...signOf(format),
    }).format(number);
  return new Intl.NumberFormat(locale, {
    ...signOf(format),
    notation: "compact",
    // "$3K", not "$3.0K": a currency's own cents don't apply to a short tick.
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
    ...(format?.kind === "currency" && format.currency
      ? { style: "currency", currencyDisplay: "narrowSymbol", currency: format.currency }
      : {}),
  }).format(number);
}

/**
 * A headline number, compact past ten thousand ("$19.8M", "214.9K") so it
 * reads at a glance; smaller ones, and percents, read as `formatValue` has
 * them. Show the exact value nearby, e.g. in a tooltip.
 */
export function formatCompact(value: unknown, format?: ValueFormat, locale?: string): string {
  const number =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(number) || Math.abs(number) < 10_000 || format?.kind === "percent")
    return formatValue(value, format, locale);
  return new Intl.NumberFormat(locale, {
    ...signOf(format),
    notation: "compact",
    maximumFractionDigits: 1,
    ...(format?.kind === "currency" && format.currency
      ? { style: "currency", currencyDisplay: "narrowSymbol", currency: format.currency }
      : {}),
  }).format(number);
}

/**
 * A ClickHouse date or timestamp ("2015-07-01" or "2015-07-01 00:00:00") as
 * UTC. Read as written, Chrome takes it as local time (so 1 July can show as
 * 30 June east of UTC) and Safari can't read it at all.
 */
function utcDate(value: string) {
  const iso = value.replace(" ", "T");
  return new Date(
    /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.length === 10 ? `${iso}T00:00:00` : iso}Z`,
  );
}

/** A time grain, as a query's `by`. */
export type TimeGrain = "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year";

/** A period label for its grain: "Jul 2015" for a month, "Q3 2015" for a quarter, "1 Jul 2015" for a day. */
export function formatPeriod(value: unknown, grain?: TimeGrain, locale?: string): string {
  return periodLabel(value, grain, locale, true);
}

/**
 * Labels for periods side by side, e.g. along an axis: shorter, without the
 * year, while every one is in the current year. Otherwise each says its year,
 * so a range from one December to the next doesn't read as one day twice.
 */
export function periodTicks(
  values: readonly unknown[],
  grain?: TimeGrain,
  locale?: string,
  now: Date = new Date(),
): (value: unknown) => string {
  const year = String(now.getUTCFullYear());
  const thisYear = values.every((value) => typeof value === "string" && value.startsWith(year));
  return (value) => periodLabel(value, grain, locale, !thisYear);
}

function periodLabel(
  value: unknown,
  grain: TimeGrain | undefined,
  locale: string | undefined,
  withYear: boolean,
): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value))
    return formatLabel(value, locale);
  const date = utcDate(value);
  if (Number.isNaN(date.getTime())) return formatLabel(value, locale);
  const utc = { timeZone: "UTC" } as const;
  const year = withYear ? ({ year: "numeric" } as const) : {};
  if (grain === "year")
    return new Intl.DateTimeFormat(locale, { year: "numeric", ...utc }).format(date);
  if (grain === "quarter")
    return `Q${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
  if (grain === "month")
    return new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", ...utc }).format(
      date,
    );
  if (grain === "hour" || grain === "minute")
    return new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      ...year,
      minute: grain === "minute" ? "2-digit" : undefined,
      ...utc,
    }).format(date);
  const day = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...year,
    ...utc,
  }).format(date);
  return grain === "week" ? `Week of ${day}` : day;
}

/** Whether a column holds dates, so a chart can treat it as time. */
export function isDateColumn(rows: readonly Readonly<Record<string, unknown>>[], column: string) {
  return (
    rows.length > 0 &&
    rows.every(
      (row) => typeof row[column] === "string" && /^\d{4}-\d{2}-\d{2}/.test(row[column] as string),
    )
  );
}
