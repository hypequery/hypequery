import type { AnalysisTile, ChartDisplay, ChartSpec } from "./document";
import type { DashboardDatasetFields } from "./field-catalog";
import { calculationLabels } from "./calculations";
import { transformFormats } from "./transforms";

type ValueFormat = NonNullable<ChartSpec["format"]>;

const GRAIN_LABELS: Record<NonNullable<AnalysisTile["query"]["by"]>, string> = {
  minute: "Minute",
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};

/**
 * A tile's chart as the dashboard draws it: with the data model's labels and
 * formats for the fields it uses, so a table reads "Revenue" in dollars rather
 * than `revenue` as a bare number. Stored charts often lack them (the editor
 * and chat build charts without the dataset's shape). Whatever the chart
 * carries wins; nothing here is saved back to the document.
 */
export function chartWithModel(
  tile: AnalysisTile,
  fields: readonly DashboardDatasetFields[] | undefined,
  /** The dashboard's display defaults; the tile's own options win. */
  defaults?: ChartDisplay,
): ChartSpec {
  const { query } = tile;
  const chart = withDisplayDefaults(tile.chart, defaults);
  const catalog = fields?.find((entry) => entry.dataset === tile.dataset);
  const measures = query.measures ?? [];
  const used = [
    ...new Set([
      ...(query.dimensions ?? []),
      ...measures,
      ...(chart.x ? [chart.x] : []),
      ...(chart.series ? [chart.series] : []),
      ...(chart.y ?? []),
    ]),
  ];

  const labels: Record<string, string> = {};
  if (catalog) {
    const known = new Map<string, string>([
      ...catalog.dimensions.map((field) => [field.name, field.label] as const),
      ...catalog.measures.map((field) => [field.name, field.label] as const),
    ]);
    for (const name of used) {
      const label = known.get(name);
      if (label && !chart.labels?.[name]) labels[name] = label;
    }
    // Calculation columns read from their measures' labels ("Revenue (previous
    // month)"), over the field names a chart chosen without the model used.
    if (query.calculations?.length) {
      const model = calculationLabels(query, Object.fromEntries(known));
      const plain = calculationLabels(query, {});
      for (const [name, label] of Object.entries(model)) {
        const own = chart.labels?.[name];
        if (!own || (own === plain[name] && own !== label)) labels[name] = label;
      }
    }
  }
  // A grain's rows carry its periods in `period`.
  if (query.by && !chart.labels?.period) labels.period = GRAIN_LABELS[query.by];

  const formats: Record<string, ValueFormat> = {};
  for (const [index, name] of measures.entries()) {
    const format = catalog?.measures.find((measure) => measure.name === name)?.format;
    // The chart's own `format` is its first measure's.
    if (!format || chart.formats?.[name] || (index === 0 && chart.format)) continue;
    formats[name] = format;
  }
  // Columns a transform or calculation adds read as the measures they come from
  // (revenue_current, revenue_previous), a change with its sign.
  if (query.transforms?.length || query.calculations?.length) {
    const first = measures[0] && chart.format ? { [measures[0]]: chart.format } : {};
    const from = { ...formats, ...first, ...chart.formats };
    // What a chart chosen without the model's formats carries for them, which the model's replace.
    const plain = transformFormats(query, {});
    for (const [name, format] of Object.entries(transformFormats(query, from))) {
      const own = chart.formats?.[name];
      // Charts saved before `fraction` existed carry the plain format without it.
      const bare = (value: ValueFormat | undefined) =>
        JSON.stringify(value && { ...value, fraction: undefined });
      if (!own || bare(own) === bare(plain[name])) formats[name] = format;
      // A ratio saved before `fraction` existed is still a fraction, however it's styled.
      else if (format.fraction && own.kind === "percent" && own.fraction === undefined)
        formats[name] = { ...own, fraction: true };
    }
  }
  const single = measures.length === 1 && !chart.format ? formats[measures[0]!] : undefined;

  if (!Object.keys(labels).length && !Object.keys(formats).length) return chart;
  return {
    ...chart,
    ...(single ? { format: single } : {}),
    // Only names and formats the chart doesn't set, or set as plain field names, are here.
    ...(Object.keys(labels).length ? { labels: { ...chart.labels, ...labels } } : {}),
    ...(Object.keys(formats).length ? { formats: { ...chart.formats, ...formats } } : {}),
  };
}

/**
 * The chart a tile's run drew (a comparison adds columns to it), in the tile's
 * look as it is now. A change to the look alone never runs the tile again, so
 * the run's own copy of it may be out of date. From the run come the columns,
 * and the names and formats of those the tile itself doesn't have.
 */
export function inLookOf(ran: ChartSpec, own: ChartSpec): ChartSpec {
  const added = (entries: Readonly<Record<string, unknown>> | undefined) =>
    Object.fromEntries(
      Object.entries(entries ?? {}).filter(
        ([field]) => ran.previous?.[field] || (ran.y?.includes(field) && !own.y?.includes(field)),
      ),
    );
  const labels = { ...added(ran.labels), ...own.labels } as ChartSpec["labels"];
  const formats = { ...added(ran.formats), ...own.formats } as ChartSpec["formats"];
  const { type, x, y, series, compare, previous, additive } = ran;
  return {
    ...own,
    type,
    ...(x ? { x } : {}),
    ...(y ? { y } : {}),
    ...(series ? { series } : {}),
    ...(compare ? { compare } : {}),
    ...(previous ? { previous } : {}),
    ...(additive ? { additive } : {}),
    ...(Object.keys(labels!).length ? { labels } : {}),
    ...(Object.keys(formats!).length ? { formats } : {}),
  };
}

/** A chart with the dashboard's display defaults under its own options. */
export function withDisplayDefaults(
  chart: ChartSpec,
  defaults: ChartDisplay | undefined,
): ChartSpec {
  if (!defaults || !Object.keys(defaults).length) return chart;
  return { ...chart, display: displayOver(defaults, chart.display) };
}

/** A chart's own display options over its dashboard's: each axis and the colours option by option. */
export function displayOver(
  defaults: ChartDisplay | undefined,
  own: ChartDisplay | undefined,
): ChartDisplay {
  const parts = (["xAxis", "yAxis", "y2Axis", "colors"] as const).flatMap((key) =>
    defaults?.[key] && own?.[key] ? [[key, { ...defaults[key], ...own[key] }]] : [],
  );
  return { ...defaults, ...own, ...Object.fromEntries(parts) };
}
