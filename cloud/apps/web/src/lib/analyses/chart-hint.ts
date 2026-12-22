import { compareColumns } from "@hypequery/embed/internal/dashboard-lib/calculations";
import { valueColumns } from "./chart-rules";
import { chartSpecSchema, type ChartSpec, type AnalysisTile } from "./document";

/**
 * The chart the assistant may ask for on a card or tile: every option a saved
 * chart has (AN-V1), so chat answers and dashboard tiles share one shape.
 * `previous` is the chart rules' own, set from the query; a hint's is ignored.
 */
export const assistantChartSchema = chartSpecSchema.partial();

const COMPARE_CALCULATION = {
  "previous-period": "previousPeriod",
  "previous-year": "previousYear",
} as const;

/**
 * What in a chart hint the query can't back, written for the model, which
 * reads it and corrects the call: a comparison with no calculation for it
 * (a chart that claims a comparison must draw one), and columns the
 * result doesn't have. Empty when the hint fits.
 */
export function chartHintProblems(
  query: AnalysisTile["query"],
  chart: Partial<ChartSpec> | undefined,
): string[] {
  if (!chart) return [];
  const problems: string[] = [];
  const values = valueColumns(query);
  const known = new Set(values);
  const listed = values.join(", ") || "none";
  if (chart.compare && !compareColumns(query, chart.compare).some((c) => known.has(c.column))) {
    const measures = JSON.stringify(query.measures?.length ? query.measures : ["<measure>"]);
    problems.push(
      `chart.compare "${chart.compare}" needs a calculation for it in the query, or the chart would show only the plain series. ` +
        `Add one with \`by\`: {"name":"cmp","compare":{"to":"${COMPARE_CALCULATION[chart.compare]}","measures":${measures}}}, then compare draws each measure beside its earlier value.`,
    );
  }
  const unknown = (columns: readonly string[] | undefined) =>
    (columns ?? []).filter((column) => !known.has(column));
  const missing = [
    ...unknown(chart.y),
    ...unknown(
      chart.referenceLines?.flatMap((line) => ("field" in line ? [line.field] : [])) ?? [],
    ),
    ...unknown(Object.keys(chart.table?.conditional ?? {})),
  ];
  if (missing.length)
    problems.push(
      `chart names ${[...new Set(missing)].map((column) => `"${column}"`).join(", ")}, which the result doesn't have as a value column. ` +
        `Its value columns: ${listed}.`,
    );
  return problems;
}
