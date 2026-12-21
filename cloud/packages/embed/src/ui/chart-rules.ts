import { axisFields, chartTypesFor, encodingFor, type QueryShape } from "../charts";
import type { ChartSpec } from "../protocol";
import {
  calculationLabels,
  changeColumns,
  compareColumns,
  previousColumns,
} from "./dashboard/lib/calculations";
import {
  transformFormats,
  transformQueryShape,
  transformResultFields,
} from "./dashboard/lib/transforms";

/*
 * The chart rules the app and the SDK share (decision 0015 §5), so an answer the
 * assistant made and one the end user edited with a card's controls are drawn
 * alike. The app re-exports them from `lib/analyses/chart-rules`.
 */

type ChartType = ChartSpec["type"];

/** What a dataset says about its fields, where the caller knows the contract. */
export type DatasetShape = {
  /** Dimensions holding dates or timestamps. */
  readonly timeDimensions: ReadonlySet<string>;
  /** How each measure's values read, e.g. US dollars. */
  readonly formats: Readonly<Record<string, NonNullable<ChartSpec["format"]>>>;
  /** How each field reads, e.g. "Total revenue". */
  readonly labels?: Readonly<Record<string, string>>;
  /** Measures whose values add up (sums and counts), so they may be stacked. */
  readonly additive?: ReadonlySet<string>;
};

/**
 * The chart a query's shape calls for when nobody asked for one (decision
 * 0015 §5):
 *
 * - no measure: a table;
 * - no dimension and no time grain: one KPI per measure;
 * - a time grain: a line over `period`, one per measure, or split by a single
 *   dimension when there is one measure;
 * - one dimension: bars; two with one measure: stacked bars;
 * - one date or timestamp dimension and no grain: a line over it;
 * - anything wider: a table.
 */
function defaultType(query: QueryShape, shape?: DatasetShape): ChartType {
  const dimensions = query.dimensions ?? [];
  const measures = query.measures ?? [];
  if (measures.length === 0) return "table";
  if (query.by !== undefined) {
    if (dimensions.length > 1 || (dimensions.length === 1 && measures.length > 1)) return "table";
    return "line";
  }
  if (dimensions.length === 0) return "kpi";
  if (dimensions.length === 1) return shape?.timeDimensions.has(dimensions[0]!) ? "line" : "bar";
  if (dimensions.length === 2 && measures.length === 1) {
    // Stacking adds the parts up: right for sums and counts, not for averages.
    const stacks = !shape?.additive || shape.additive.has(measures[0]!);
    return stacks ? "stacked-bar" : "bar";
  }
  return "table";
}

/** The look a hint carries along, whatever type the rules settle on. */
const STYLE_KEYS = [
  "stack",
  "orientation",
  "lines",
  "rightAxis",
  "layout",
  "referenceLines",
  "display",
  "table",
] as const satisfies readonly (keyof ChartSpec)[];

type ChooseQuery = QueryShape & Parameters<typeof transformQueryShape>[0];

/**
 * Every column of a query's result a chart can draw as a value: its
 * measures, calculation columns and derived columns (rank included), in
 * result order. A chart's `y` names some of these (AN-V1).
 */
export function valueColumns(query: ChooseQuery): string[] {
  const axes = new Set(axisFields(transformQueryShape(query)));
  return transformResultFields(query).filter((field) => !axes.has(field));
}

/**
 * The chart a query's shape calls for (decision 0015 §5). Which types a
 * shape can draw, and how each lays out its fields, is the chart core's
 * (`@hypequery/embed/internal/charts`); this adds the defaults and the data
 * model's labels and formats. A hint, from the model or the user, is kept when
 * its type fits the shape; otherwise the default rule wins. Its axis and split are
 * kept when they are fields of the query, and its look (labels, formats,
 * stacking, display and table options) always is. Labels and numbers always
 * come from the result rows.
 *
 * Values (`y`): the hint's, when each is a value column of the result (a
 * measure or a calculation column such as `revenue_change_pct`); otherwise
 * the measures and the calculation columns worth drawing (not a rank, nor a
 * compare's absolute change). A number shows its measures, with each one's
 * earlier value as its change rather than a figure of its own.
 *
 * A comparison (`compare`) is kept only when the query has a calculation for
 * it; it draws each compared measure beside its earlier value. `previous` is
 * always the query's: which drawn columns hold a drawn measure's earlier value.
 *
 * With the dataset's shape, values take the first measure's format (e.g. US
 * dollars) unless the hint sets one.
 */
export function chooseChart(
  query: ChooseQuery,
  hint?: Partial<ChartSpec>,
  shape?: DatasetShape,
): ChartSpec {
  const transformed = transformQueryShape(query);
  const dimensions = transformed.dimensions;
  const measures = transformed.measures;
  const values = valueColumns(query);
  // Columns a transform or calculation adds read as the fields they come from (e.g. revenue_current).
  const formatsOf = { ...transformFormats(query, shape?.formats ?? {}), ...shape?.formats };
  const format = hint?.format ?? (measures[0] ? formatsOf[measures[0]] : undefined);
  // What the chart needs to read like the data model: labels, every value's
  // format, and which measures may be stacked. The hint's own names win.
  const fields = [...dimensions, ...values];
  const modelLabels = Object.fromEntries(
    fields.flatMap((field) => (shape?.labels?.[field] ? [[field, shape.labels[field]]] : [])),
  );
  const labels = {
    ...modelLabels,
    ...pick(calculationLabels(query, { ...modelLabels, ...hint?.labels }), values),
    ...hint?.labels,
  };
  const formats = {
    ...Object.fromEntries(
      values.flatMap((column) => (formatsOf[column] ? [[column, formatsOf[column]]] : [])),
    ),
    ...hint?.formats,
  };
  const additive = shape?.additive
    ? measures.filter((measure) => shape.additive!.has(measure))
    : (hint?.additive ?? []);
  const style = Object.fromEntries(
    STYLE_KEYS.flatMap((key) => (hint?.[key] !== undefined ? [[key, hint[key]]] : [])),
  ) as Partial<ChartSpec>;

  // A comparison draws only from the query's own calculation for it.
  const valueSet = new Set(values);
  const compared = hint?.compare
    ? compareColumns(query, hint.compare).filter(
        (column) => valueSet.has(column.column) && valueSet.has(column.of),
      )
    : [];
  const compare = compared.length ? hint!.compare : undefined;
  const earlier = compare
    ? compared
    : previousColumns(query).filter(
        (column) => valueSet.has(column.column) && valueSet.has(column.of),
      );
  const asked = hint?.y?.length && hint.y.every((column) => valueSet.has(column)) ? hint.y : null;

  const keep = (spec: ChartSpec): ChartSpec => {
    const drawn = new Set(spec.y ?? []);
    const previous = Object.fromEntries(
      earlier
        .filter((column) => drawn.has(column.of))
        .map((column) => [column.column, { of: column.of, period: column.period }]),
    );
    return {
      ...spec,
      ...(compare ? { compare } : {}),
      ...(Object.keys(previous).length ? { previous } : {}),
      ...(format ? { format } : {}),
      ...(Object.keys(labels).length ? { labels } : {}),
      ...(Object.keys(formats).length ? { formats } : {}),
      ...(additive.length ? { additive } : {}),
      ...style,
    };
  };

  const choices = chartTypesFor({ ...transformed, calculations: query.calculations });
  const type =
    hint?.type && choices.includes(hint.type) ? hint.type : defaultType(transformed, shape);
  if (type === "table") return keep({ type: "table" });
  // A number shows each measure once: its earlier values and changes are its delta.
  const ownDelta = new Set([
    ...previousColumns(query).map((column) => column.column),
    ...changeColumns(query.calculations),
  ]);
  const comparedMeasures = [...new Set(compared.map((column) => column.of))];
  // Asked-for columns follow the same shape as a type switch (`chartAsType`):
  // a number never shows a companion (an earlier value, a change) as a figure
  // of its own, and a chart that carries a measure's earlier value
  // (`previous`, as a number does) draws it beside that measure again, so
  // line → number → line keeps the dashed line. A y given fresh (the model's,
  // with no `previous`) draws each named measure's earlier values beside it
  // too: a query that compares periods is drawn compared (B1).
  const askedKpi = asked?.filter((column) => !ownDelta.has(column));
  const carried = hint?.previous;
  const askedDrawn = asked?.flatMap((column) => [
    column,
    ...earlier
      .filter(
        (companion) =>
          companion.of === column &&
          (!carried || carried[companion.column]?.of === column) &&
          !asked.includes(companion.column),
      )
      .map((companion) => companion.column),
  ]);
  const y =
    type === "kpi"
      ? askedKpi?.length
        ? askedKpi
        : (asked ?? (compare ? comparedMeasures : measures.filter((m) => !ownDelta.has(m))))
      : (askedDrawn ??
        (compare ? compared.flatMap((column) => [column.of, column.column]) : measures));
  const unique = [...new Set(y)];
  if (type === "kpi") return keep({ type: "kpi", y: unique });
  return keep({ type, ...encodingFor(type, transformed, hint), y: unique });
}

const pick = (record: Readonly<Record<string, string>>, keys: readonly string[]) =>
  Object.fromEntries(keys.flatMap((key) => (record[key] ? [[key, record[key]]] : [])));

/** A chart with changes over it: display, table, labels and formats merge; the rest replace. */
export function mergeChart(current: ChartSpec, change: Partial<ChartSpec>): Partial<ChartSpec> {
  const merged = (key: "display" | "table" | "labels" | "formats") =>
    change[key] || current[key] ? { [key]: { ...current[key], ...change[key] } } : {};
  return {
    ...current,
    ...change,
    ...merged("display"),
    ...merged("table"),
    ...merged("labels"),
    ...merged("formats"),
  };
}
