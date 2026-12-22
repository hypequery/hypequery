import { isBaseMeasure, isDerivedMeasure, type AnyMeasure } from "@/lib/contracts";
import { formatExpression, renameReferences } from "@/lib/datasets/format";

export const EDITABLE_MEASURE_TYPES = [
  "count",
  "sum",
  "countDistinct",
  "avg",
  "min",
  "max",
  "argMax",
  "argMin",
  "percentile",
  "stddev",
  "variance",
  "derived",
] as const;

/** Text stays editable while incomplete; the server compiles it before storage. */
export type MeasureEdit = {
  originalName?: string;
  name: string;
  type: string;
  field: string;
  formula: string;
  label: string;
  description: string;
  format: string;
  currency: string;
  argField?: string;
  level?: string;
};

/**
 * A measure as an editor row. A contract 3 window or shift is listed by its
 * kind (`window`, `shift`) with no field or formula: the row editor keeps its
 * definition and edits only its copy.
 */
export function measureEditOf(measure: AnyMeasure): MeasureEdit {
  return {
    originalName: measure.name,
    name: measure.name,
    type: isBaseMeasure(measure) ? measure.aggregation : measure.kind,
    field: isBaseMeasure(measure) ? measure.field : "",
    formula: isDerivedMeasure(measure)
      ? formatExpression(
          renameReferences(
            measure.expression,
            new Map(measure.uses.map((use) => [use.alias, use.measure])),
          ),
        )
      : "",
    label: measure.label ?? "",
    description: measure.description ?? "",
    format: measure.format ?? "",
    currency: measure.currency ?? "",
    ...(isBaseMeasure(measure) &&
    (measure.aggregation === "argMax" || measure.aggregation === "argMin")
      ? { argField: measure.argField ?? "" }
      : {}),
    ...(isBaseMeasure(measure) && measure.aggregation === "percentile"
      ? { level: levelText(measure.level) }
      : {}),
  };
}

/** A percentile level as the editor shows it: blank when unset. */
export const levelText = (level: number | undefined) => (level === undefined ? "" : String(level));

/** A typed percentile level from 0 to 1 (0.5 is the median), or null when it isn't one. */
export function percentileLevelOf(text: string | undefined): number | null {
  const level = text?.trim() ? Number(text) : NaN;
  return Number.isFinite(level) && level >= 0 && level <= 1 ? level : null;
}
