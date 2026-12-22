import {
  DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS,
  PROTOCOL_IDENTIFIER_LIMITS,
} from "@hypequery/protocol";
import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import type { DiscoveredColumn } from "@hypequery/onboard-engine/introspection";
import { protocolTypeOf } from "@hypequery/onboard-engine/field-type";
import { isTupleElementField } from "@hypequery/onboard-engine/tuple-elements";
import type { MeasureEdit } from "./measure-input";
import type { DimensionEdit } from "./dimension-input";
export type FieldSuggestion =
  | { id: string; kind: "measure"; column: string; reason: string; edit: MeasureEdit }
  | { id: string; kind: "dimension"; column: string; reason: string; edit: DimensionEdit };
export const MAX_FIELD_SUGGESTIONS = 24;
const safeName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const title = (name: string) =>
  name.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase());
/** Type-only suggestions: no data sampling or guesses about unbounded String cardinality. */
export function suggestDatasetFields(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  columns: readonly DiscoveredColumn[],
  measures: readonly MeasureEdit[],
  dimensions: readonly DimensionEdit[],
): FieldSuggestion[] {
  const modeled = new Set([
    ...measures.map((measure) => measure.field),
    ...dimensions.map((dimension) => dimension.field),
  ]);
  // Keep SQL-backed source columns out of suggestions without changing their definitions.
  dataset.dimensions.forEach((dimension) => {
    if (dimension.source.kind === "sql-expression")
      dimension.source.dependencies.forEach((field) => modeled.add(field));
  });
  dataset.measures.forEach((measure) => {
    if (!("kind" in measure) && measure.sql)
      measure.sql.dependencies.forEach((field) => modeled.add(field));
  });
  const names = new Set([
    ...measures.map((measure) => measure.name),
    ...dimensions.map((dimension) => dimension.name),
  ]);
  const seen = new Set<string>();
  const nameFor = (base: string) => {
    const bounded = base.slice(0, PROTOCOL_IDENTIFIER_LIMITS.maxSegmentBytes - 12);
    let name = bounded,
      suffix = 2;
    while (names.has(name)) name = `${bounded}_${suffix++}`;
    names.add(name);
    return name;
  };
  const result: FieldSuggestion[] = [];
  const counts = { measure: 0, dimension: 0 };
  for (const column of columns) {
    // A `column.element` tuple element is suggested as a dimension named `column_element`.
    const element = isTupleElementField(column.name);
    if (
      !column.supported ||
      !(safeName.test(column.name) || element) ||
      column.name.length > PROTOCOL_IDENTIFIER_LIMITS.maxSegmentBytes ||
      modeled.has(column.name) ||
      seen.has(column.name)
    )
      continue;
    seen.add(column.name);
    const type = protocolTypeOf(column.type);
    if (!type) continue;
    const idColumn =
      !element && /(?:^id$|_id$)/i.test(column.name) && (type === "string" || type === "number");
    // Measures read columns, never tuple elements.
    if (element && type === "number") continue;
    if (idColumn || type === "number") {
      if (
        counts.measure >=
        Math.min(
          MAX_FIELD_SUGGESTIONS,
          DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems - measures.length,
        )
      )
        continue;
      counts.measure++;
      const count = idColumn;
      result.push({
        id: `measure:${column.name}`,
        kind: "measure",
        column: column.name,
        reason: count ? "Identifier column · count distinct" : "Numeric column · sum",
        edit: {
          name: nameFor(`${count ? "distinct" : "sum"}_${column.name}`),
          type: count ? "countDistinct" : "sum",
          field: column.name,
          formula: "",
          label: `${count ? "Distinct" : "Total"} ${title(column.name)}`,
          description: "",
          format: "number",
          currency: "",
        },
      });
      continue;
    }
    const shortString = /FixedString\((\d+)\)/.exec(column.type);
    const categorical =
      type === "string" &&
      (/(?:LowCardinality|Enum\d*)\(/.test(column.type) ||
        (shortString !== null && Number(shortString[1]) <= 64));
    if (type !== "timestamp" && type !== "boolean" && !categorical) continue;
    if (
      counts.dimension >=
      Math.min(
        MAX_FIELD_SUGGESTIONS,
        DEFAULT_PROTOCOL_DEPLOYMENT_LIMITS.maxDatasetItems - dimensions.length,
      )
    )
      continue;
    counts.dimension++;
    result.push({
      id: `dimension:${column.name}`,
      kind: "dimension",
      column: column.name,
      reason: element
        ? "Tuple element · dimension"
        : type === "timestamp"
          ? "Date/time column · timestamp dimension"
          : type === "boolean"
            ? "Boolean column · categorical dimension"
            : "Categorical column · dimension",
      edit: {
        name: nameFor(column.name.replace(".", "_")),
        type,
        field: column.name,
        label: title(column.name.replace(".", "_")),
        description: "",
        filterable: true,
        groupable: true,
      },
    });
  }
  return result;
}
