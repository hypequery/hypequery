import { EDITABLE_MEASURE_TYPES, type MeasureEdit } from "./measure-input";

const AGGREGATE =
  /^\s*([A-Za-z]+)\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*([A-Za-z0-9_.]+)\s*)?\)\s*$/;
const BASE_TYPES = new Set<string>(EDITABLE_MEASURE_TYPES.filter((type) => type !== "derived"));
const SELECTION = new Set(["argMax", "argMin"]);

/** The aggregation's second argument: argMax/argMin's column, or a percentile's level. */
function parameterOf(edit: MeasureEdit) {
  if (SELECTION.has(edit.type)) return edit.argField;
  if (edit.type === "percentile") return edit.level;
  return undefined;
}

/** One-line text for a measure, as the change-set card shows and edits it. */
export function definitionOf(edit: MeasureEdit): string {
  if (edit.type === "derived") return edit.formula;
  const parameter = parameterOf(edit);
  return `${edit.type}(${edit.field}${parameter ? `, ${parameter}` : ""})`;
}

/**
 * Applies the one-line definition someone typed to a measure edit:
 * `aggregation(column)` makes a base measure, with argMax/argMin's column or a
 * percentile's level as the second argument; anything else is a derived
 * formula. Fixed filters are kept by the server, which validates the result
 * like a table edit, so no text is trusted here.
 */
export function withDefinition(edit: MeasureEdit, name: string, definition: string): MeasureEdit {
  const match = AGGREGATE.exec(definition);
  if (match && BASE_TYPES.has(match[1]!)) {
    const [, type, field, parameter] = match as unknown as [string, string, string, string?];
    const rest = { ...edit };
    delete rest.argField;
    delete rest.level;
    return {
      ...rest,
      name,
      type,
      field,
      formula: "",
      ...(SELECTION.has(type) ? { argField: parameter ?? "" } : {}),
      ...(type === "percentile" ? { level: parameter ?? "" } : {}),
    };
  }
  return { ...edit, name, type: "derived", field: "", formula: definition.trim() };
}
