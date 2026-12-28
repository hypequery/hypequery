import { tupleElementOfSource } from "@hypequery/onboard-engine/tuple-elements";
import { filterNameOf, isGeneratedFieldFilter } from "@/lib/semantic-draft/contract/field-filters";
import type {
  ProtocolDatasetFilter,
  ProtocolDatasetRelationship,
  ProtocolSemanticMetadata,
} from "@hypequery/protocol";
import {
  datasetAllowedFilters,
  datasetAlternateTimeFields,
  datasetSegments,
  isBaseMeasure,
  isDerivedMeasure,
  isTimeMeasure,
  type AnyDataset,
  type AnyMeasure,
} from "@/lib/contracts";

import { formatExpression, formatOperator, renameReferences } from "@/lib/datasets/format";
import { mergeDefinition, mergeNote, mergeTypeLabel } from "@/lib/datasets/merge-measure";
import {
  APPROXIMATE_NOTE,
  TIME_MEASURE_NOTE,
  isApproximateMeasure,
  measureKind,
  timeMeasureDefinition,
  timeMeasureLabel,
  type MeasureKind,
} from "@/lib/datasets/contract-features";

/**
 * Display rows for the read-only Data Model table, one builder per tab
 * in tab order. Pure, so the table renders every contract 2 and contract 3
 * feature the same way for any Published version, reading each version's
 * fields through `@/lib/contracts`. Text formatting lives in `@/lib/datasets/format`.
 */

type Dataset = AnyDataset;

// Measures

export type MeasureRow = {
  readonly name: string;
  readonly label: string;
  /** What it is, e.g. "Sum", "Rolling 7 days", "Count distinct (approximate)". */
  readonly type: string;
  readonly kind: MeasureKind;
  /** Contract 3: an estimate rather than an exact aggregate. */
  readonly approximate: boolean;
  /** The aggregated field, the formula of a derived measure, or what a time measure wraps. */
  readonly definition: string;
  readonly filters: readonly string[];
  /** A line on how it computes, where the type alone would mislead. */
  readonly note: string | null;
  readonly format: string | null;
  readonly description: string | null;
};

const AGGREGATION_LABELS: Record<string, string> = {
  sum: "Sum",
  count: "Count",
  countDistinct: "Count distinct",
  approxCountDistinct: "Count distinct",
  avg: "Average",
  min: "Min",
  max: "Max",
  argMax: "Arg max",
  argMin: "Arg min",
  stddev: "Std. deviation",
  variance: "Variance",
};

type BaseMeasure = Extract<AnyMeasure, { readonly aggregation: unknown }>;

function baseMeasureType(measure: BaseMeasure): string {
  // A merge of stored states: say what it counts, e.g. "Unique count (merged)".
  if (measure.aggregation === "merge") return mergeTypeLabel(measure.stateFunction);
  if (measure.aggregation === "percentile") {
    return measure.level === undefined
      ? "Percentile"
      : `Percentile (p${Math.round(measure.level * 100)})`;
  }
  return AGGREGATION_LABELS[measure.aggregation] ?? measure.aggregation;
}

/**
 * What a nested or total measure is called, or null for any other. Read by
 * name: the pinned protocol's types don't have these kinds yet.
 */
function multiStageLabel(measure: AnyMeasure): string | null {
  const kind = "kind" in measure ? String(measure.kind) : null;
  return kind === "nested" ? "Nested" : kind === "total" ? "Total" : null;
}

function measureType(measure: AnyMeasure): string {
  const type = isTimeMeasure(measure)
    ? timeMeasureLabel(measure)
    : isBaseMeasure(measure)
      ? baseMeasureType(measure)
      : (multiStageLabel(measure) ?? "Derived");
  return isApproximateMeasure(measure) ? `${type} (approximate)` : type;
}

function derivedDefinition(measure: Extract<AnyMeasure, { readonly kind: "derived" }>): string {
  // Show the formula over the measures it uses, not over its local aliases.
  const measures = new Map(measure.uses.map((use) => [use.alias as string, use.measure as string]));
  return formatExpression(renameReferences(measure.expression, measures));
}

function measureDefinition(measure: AnyMeasure): string {
  if (isTimeMeasure(measure)) return timeMeasureDefinition(measure);
  if (isDerivedMeasure(measure)) return derivedDefinition(measure);
  if ("measure" in measure) return `of ${measure.measure}`;
  if (measure.aggregation === "merge") return mergeDefinition(measure.field, measure.stateFunction);
  // A SQL-backed measure aggregates its expression instead of the field.
  const field = measure.sql ? `SQL: ${measure.sql.sql}` : measure.field;
  return measure.argField === undefined ? field : `${field} by ${measure.argField}`;
}

function measureNote(measure: AnyMeasure): string | null {
  const notes = [
    isBaseMeasure(measure) && measure.aggregation === "merge"
      ? mergeNote(measure.stateFunction)
      : null,
    isTimeMeasure(measure) ? TIME_MEASURE_NOTE : null,
    isApproximateMeasure(measure) ? APPROXIMATE_NOTE : null,
  ].filter(Boolean);
  return notes.length ? notes.join(" ") : null;
}

function measureFormat(metadata: ProtocolSemanticMetadata): string | null {
  const unit = metadata.currency ?? metadata.unit;
  if (metadata.format && unit) return `${metadata.format} (${unit})`;
  return metadata.format ?? unit ?? null;
}

export function measureRows(dataset: Dataset): MeasureRow[] {
  return (dataset.measures as readonly AnyMeasure[]).map((measure) => ({
    name: measure.name,
    label: measure.label ?? measure.name,
    type: measureType(measure),
    kind: measureKind(measure),
    approximate: isApproximateMeasure(measure),
    definition: measureDefinition(measure),
    // Fixed filters are extension 1 or 2 expressions; either prints the same way.
    filters: isBaseMeasure(measure)
      ? measure.filters.map((filter) => formatExpression(filter))
      : [],
    note: measureNote(measure),
    format: measureFormat(measure),
    description: measure.description ?? null,
  }));
}

// Dimensions and filters

export type DimensionRow = {
  readonly name: string;
  readonly label: string;
  readonly type: string;
  readonly column: string;
  /** The dataset's default time key (`timeField`). */
  readonly isTimeField: boolean;
  /** Contract 3: a further time key a query may select with `timeKey` (RFC 0029). */
  readonly isAlternateTimeField: boolean;
  readonly filterable: boolean;
  /**
   * The filter name queries use for it: its own name when it is filterable or
   * has a filter named after it, otherwise a declared filter on it, or null.
   */
  readonly filterName: string | null;
  readonly groupable: boolean;
  readonly description: string | null;
};

export type FilterRow = {
  readonly name: string;
  readonly label: string;
  readonly field: string;
  readonly operators: string;
  readonly description: string | null;
  /** Generated by the app for a filterable dimension rather than declared. */
  readonly generated: boolean;
};

export function dimensionRows(dataset: Dataset): DimensionRow[] {
  const alternates = new Set(datasetAlternateTimeFields(dataset).map(String));
  return dataset.dimensions.map((dimension) => ({
    name: dimension.name,
    label: dimension.label ?? dimension.name,
    type: dimension.type,
    column:
      dimension.source.kind === "column"
        ? dimension.source.column
        : (tupleElementOfSource(dimension.source, dimension.type) ??
          `SQL: ${dimension.source.sql}`),
    isTimeField: (dataset.timeField as string | undefined) === dimension.name,
    isAlternateTimeField: alternates.has(String(dimension.name)),
    filterable: dimension.filterable,
    filterName: filterNameOf(dataset, dimension),
    groupable: dimension.groupable,
    description: dimension.description ?? null,
  }));
}

export function filterRows(dataset: Dataset): FilterRow[] {
  return datasetAllowedFilters(dataset).map((filter: ProtocolDatasetFilter) => ({
    name: filter.name,
    // A filter named after its dimension shares the dimension's label.
    label:
      filter.label ??
      dataset.dimensions.find(
        (item) => item.name === filter.name && String(filter.field) === String(item.name),
      )?.label ??
      filter.name,
    field: filter.field,
    operators: filter.operators.map(formatOperator).join(", "),
    description: filter.description ?? null,
    generated: isGeneratedFieldFilter(dataset, filter),
  }));
}

// Segments (contract 3)

export type SegmentRow = {
  readonly name: string;
  readonly label: string;
  /** The rows it keeps, as a condition over the dataset's own dimensions. */
  readonly condition: string;
  readonly description: string | null;
};

/** A dataset's named segments (RFC 0015); none on a contract 2 dataset. */
export function segmentRows(dataset: Dataset): SegmentRow[] {
  return datasetSegments(dataset).map((segment) => ({
    name: segment.name,
    label: segment.label ?? segment.name,
    condition: formatExpression(segment.predicate),
    description: segment.description ?? null,
  }));
}

// Relationships

export type RelationshipRow = {
  readonly name: string;
  readonly cardinality: string;
  readonly target: string;
  readonly join: string;
  readonly queryable: boolean;
};

const CARDINALITY: Record<ProtocolDatasetRelationship["kind"], string> = {
  belongsTo: "Many to one",
  hasMany: "One to many",
  hasOne: "One to one",
};

export function relationshipRows(dataset: Dataset): RelationshipRow[] {
  return dataset.relationships.map((relationship) => ({
    name: relationship.name,
    cardinality: CARDINALITY[relationship.kind],
    target: relationship.target,
    join: `${dataset.name}.${relationship.from} = ${relationship.target}.${relationship.to}`,
    queryable: relationship.queryable,
  }));
}
