import type { ProtocolIdentifier, ProtocolQualifiedIdentifier } from "@hypequery/protocol";
import { isProtocolNullCheckOperator } from "@hypequery/protocol";
import { z } from "zod";
import { SAFE_IDENTIFIER } from "@hypequery/onboard-engine/introspection";
import { isTupleElementField } from "@hypequery/onboard-engine/tuple-elements";
import { SOURCE_PATTERN } from "@hypequery/onboard-engine/table-ref";
import { FILTER_OPERATORS } from "../contract/filter-input";
import { businessProfileInput } from "../draft/business-profile";

// ---- Runtime validation (the model's input is untrusted) ----

export const AGGREGATIONS = [
  "sum",
  "count",
  "countDistinct",
  "avg",
  "min",
  "max",
  "argMax",
  "argMin",
  "percentile",
  "stddev",
  "variance",
  // Reads a column of stored aggregate states; the app fills in its function.
  "merge",
] as const;
export const TIME_GRAINS = ["day", "week", "month", "quarter", "year"] as const;
export const SENSITIVITIES = ["public", "internal", "confidential", "restricted"] as const;
export const RELATIONSHIP_KINDS = ["belongsTo", "hasMany", "hasOne"] as const;
export { FILTER_OPERATORS };

// Branded so built items type-check as protocol names; gate 1 still parses them.
const identifier = z
  .string()
  .regex(SAFE_IDENTIFIER)
  .max(128)
  .transform((value) => value as ProtocolIdentifier & ProtocolQualifiedIdentifier);
/** A dimension's column: a supported column, or a named tuple element as `column.element`. */
const dimensionColumn = z
  .string()
  .max(257)
  .refine((value) => SAFE_IDENTIFIER.test(value) || isTupleElementField(value));
const text = z.string().trim().min(1).max(4_096);
const texts = z.array(text).max(100);
const names = z.array(identifier).max(100);
const count = z.number().int().positive().max(1_000_000_000);
const currency = z.string().regex(/^[A-Z]{3}$/);
const metadataInput = {
  unit: text.optional(),
  currency: currency.optional(),
  format: text.optional(),
  timezone: text.optional(),
  sensitivity: z.enum(SENSITIVITIES).optional(),
};
const literal = z.union([z.string().max(4_096), z.number().finite(), z.boolean()]);
export const measureFilter = z
  .object({
    field: identifier,
    operator: z.enum(FILTER_OPERATORS),
    value: z.union([literal, z.array(literal).min(1).max(100)]).optional(),
  })
  .strict()
  .refine(({ operator, value }) => {
    if (isProtocolNullCheckOperator(operator)) return value === undefined;
    if (value === undefined) return false;
    if (operator === "between") return Array.isArray(value) && value.length === 2;
    return (operator === "in" || operator === "notIn") === Array.isArray(value);
  }, "Use a list for in/notIn, [low, high] for between, no value for isNull/isNotNull, and one value otherwise.");
const named = z.object({ dataset: identifier, name: identifier }).strict();
const copyInput = { label: text, description: text };
const levelInput = z.number().min(0).max(1).optional();

/** One dimension after its name, as upsert_dataset lists it and upsert_dimension sends it. */
const dimensionFields = {
  column: dimensionColumn,
  ...copyInput,
  synonyms: texts.optional(),
  filterable: z.boolean(),
  groupable: z.boolean(),
};
/** One filter override; `name` is accepted and ignored: filters are named after their dimension. */
const filterInput = {
  name: identifier.optional(),
  dimension: identifier,
  operators: z.array(z.enum(FILTER_OPERATORS)).min(1),
  ...copyInput,
  synonyms: texts.optional(),
};

export const TOOL_INPUTS = {
  get_draft: z.object({}).strict(),
  suggest_fields: z.object({ dataset: z.string() }).strict(),
  check_gates: z.object({}).strict(),
  upsert_dataset: z
    .object({
      name: identifier,
      table: z.string().regex(SOURCE_PATTERN),
      description: text,
      synonyms: texts.optional(),
      time_dimension: identifier.optional(),
      dimensions: z.array(z.object({ name: identifier, ...dimensionFields }).strict()).max(1_000),
      measures: z
        .array(
          z
            .object({
              name: identifier,
              aggregation: z.enum(AGGREGATIONS),
              column: identifier,
              arg_column: identifier.optional(),
              level: levelInput,
              ...copyInput,
              synonyms: texts,
              unit: text.optional(),
              currency: currency.optional(),
              format: text.optional(),
            })
            .strict(),
        )
        .max(1_000),
      filters: z.array(z.object(filterInput).strict()).max(1_000),
    })
    .strict(),
  remove_dataset: z.object({ name: identifier }).strict(),
  update_copy: z
    .object({
      dataset: identifier,
      target: z.enum(["dataset", "dimension", "measure", "filter"]),
      name: identifier.optional(),
      label: text.optional(),
      description: text.optional(),
      synonyms: texts.optional(),
      ...metadataInput,
    })
    .strict(),
  upsert_measure: z
    .object({
      dataset: identifier,
      name: identifier,
      original_name: identifier.optional(),
      aggregation: z.enum([...AGGREGATIONS, "derived"]),
      column: identifier.optional(),
      arg_column: identifier.optional(),
      level: levelInput,
      formula: z.string().trim().min(1).max(4_096).optional(),
      filters: z.array(measureFilter).max(20).optional(),
      ...copyInput,
      synonyms: texts,
      unit: text.optional(),
      currency: currency.optional(),
      format: text.optional(),
    })
    .strict(),
  remove_measure: named,
  upsert_dimension: z
    .object({
      dataset: identifier,
      name: identifier,
      original_name: identifier.optional(),
      ...dimensionFields,
      ...metadataInput,
    })
    .strict(),
  remove_dimension: named,
  upsert_filter: z.object({ dataset: identifier, ...filterInput }).strict(),
  remove_filter: named,
  upsert_relationship: z
    .object({
      dataset: identifier,
      name: identifier,
      kind: z.enum(RELATIONSHIP_KINDS),
      target: identifier,
      from: identifier,
      to: identifier,
      queryable: z.boolean(),
      user_confirmed: z.boolean().optional(),
    })
    .strict(),
  remove_relationship: named,
  set_access: z
    .object({
      dataset: identifier,
      tenant_column: identifier.nullable().optional(),
      roles: texts.optional(),
      scopes: texts.optional(),
      max_rows: count.nullable().optional(),
      cache_seconds: z.number().int().min(0).max(86_400).nullable().optional(),
    })
    .strict(),
  set_dataset_options: z
    .object({
      dataset: identifier,
      time_dimension: identifier.nullable().optional(),
      default_dimensions: names.optional(),
      default_time_grain: z.enum(TIME_GRAINS).nullable().optional(),
      freshness_max_age_seconds: count.nullable().optional(),
      owner: text.nullable().optional(),
      max_dimensions: count.nullable().optional(),
      max_measures: count.nullable().optional(),
      max_filters: count.nullable().optional(),
      max_result_size: count.nullable().optional(),
    })
    .strict(),
  add_example: z
    .object({ dataset: identifier, measure: identifier.optional(), example: text })
    .strict(),
  update_business_profile: businessProfileInput,
};

export type SemanticDraftToolName = keyof typeof TOOL_INPUTS;
export type ToolInput<N extends SemanticDraftToolName> = z.infer<(typeof TOOL_INPUTS)[N]>;
export type MeasureFilterInput = z.infer<typeof measureFilter>;
