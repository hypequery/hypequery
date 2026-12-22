import type Anthropic from "@anthropic-ai/sdk";
import {
  AGGREGATIONS,
  FILTER_OPERATORS,
  RELATIONSHIP_KINDS,
  SENSITIVITIES,
  TIME_GRAINS,
} from "./tool-inputs";

// ---- JSON schemas sent to the model ----
// The two big tools are not strict: their many optional fields compile to a
// grammar the API rejects as too large. Every input is re-validated below.

const str = { type: "string" } as const;
const dimensionColumnDoc = {
  type: "string",
  description:
    "A supported column, or an element of a named tuple column as column.element (from the column's tupleElements), e.g. pickup.city.",
} as const;
const strs = { type: "array", items: str } as const;
const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object" as const,
  properties,
  required,
  additionalProperties: false,
});
const copy = {
  label: { type: "string", description: "Short business name, in the user's words." },
  description: { type: "string", description: "One sentence a business user understands." },
};
const metadata = {
  unit: { type: "string", description: "E.g. orders, seconds." },
  currency: { type: "string", description: "ISO 4217 code, e.g. EUR." },
  format: { type: "string", description: "E.g. number, currency, percent." },
  timezone: { type: "string", description: "IANA time zone for timestamps, e.g. Europe/Berlin." },
  sensitivity: { type: "string", enum: SENSITIVITIES },
};
const dataset = { type: "string", description: "Name of a dataset in the draft." } as const;
const argColumn = { type: "string", description: "Required for argMax/argMin only." } as const;
const level = { type: "number", description: "0–1, required for percentile only." } as const;
const measureSynonyms = { ...strs, description: "The user's own words for this measure." } as const;
/** A dimension's properties after its name, in upsert_dataset's items and upsert_dimension. */
const dimensionProps = {
  column: dimensionColumnDoc,
  ...copy,
  synonyms: strs,
  filterable: { type: "boolean" },
  groupable: { type: "boolean" },
};
const dimensionRequired = ["name", "column", "label", "description", "filterable", "groupable"];
/** A filter override's properties, in upsert_dataset's items and upsert_filter. */
const filterProps = {
  dimension: { type: "string", description: "Name of a dimension in this dataset." },
  operators: { type: "array", items: { type: "string", enum: FILTER_OPERATORS } },
  ...copy,
  synonyms: strs,
};
const filterRequired = ["dimension", "operators", "label", "description"];
const originalName = {
  type: "string",
  description: "Current name when renaming; omit to add or replace by name.",
} as const;

export const SEMANTIC_DRAFT_TOOLS: Anthropic.Tool[] = [
  {
    name: "get_draft",
    description: "Return the current draft contract and its gate results.",
    strict: true,
    input_schema: obj({}, []),
  },
  {
    name: "diff_production",
    description:
      "Compare the draft with what is live in Production: every dataset, measure, dimension, filter and relationship added, removed or modified, with the changed properties and whether a change breaks callers. Proposals still waiting for the user's approval are not in the draft yet, so they are not included.",
    strict: true,
    input_schema: obj({}, []),
  },
  {
    name: "suggest_fields",
    description:
      "Return the suggested measures and dimensions the Data Model shows for a dataset's unmodeled columns, from column types alone: identifier columns as count distinct, numeric columns as sums, dates, booleans and short categorical strings as dimensions. Use it when the user asks about the suggestions or to add them; judge each one (a sum of coordinates or codes means nothing) and add the useful ones with upsert_measure or upsert_dimension, keeping or improving the suggested name and label.",
    strict: true,
    input_schema: obj(
      { dataset: { type: "string", description: "The dataset whose suggestions to list." } },
      ["dataset"],
    ),
  },
  {
    name: "upsert_dataset",
    description:
      "Create or replace one dataset built on a single supported table. Columns must be supported columns of that table. hypequery sets the source and preserves existing access, tenant policy and limits. Rejected with the reasons if the result is invalid or references unknown columns.",
    input_schema: obj(
      {
        name: { type: "string", description: "Identifier, e.g. orders." },
        table: {
          type: "string",
          description:
            "A supported table from the schema, by its name there: orders, or analytics.orders for a table outside the default database.",
        },
        description: copy.description,
        synonyms: strs,
        time_dimension: {
          type: "string",
          description: "Name of a timestamp dimension used as the dataset's time field.",
        },
        dimensions: {
          type: "array",
          items: obj({ name: str, ...dimensionProps }, dimensionRequired),
        },
        measures: {
          type: "array",
          items: obj(
            {
              name: str,
              aggregation: { type: "string", enum: AGGREGATIONS },
              column: str,
              arg_column: argColumn,
              level,
              ...copy,
              synonyms: measureSynonyms,
              unit: str,
              currency: metadata.currency,
              format: str,
            },
            ["name", "aggregation", "column", "label", "description", "synonyms"],
          ),
        },
        filters: {
          type: "array",
          description:
            "Overrides for filterable dimensions, named after their dimension. Every filterable dimension is filterable with its type's operators without one; declare one only to narrow its operators, add null checks or give it its own label.",
          items: obj(filterProps, filterRequired),
        },
      },
      ["name", "table", "description", "dimensions", "measures", "filters"],
    ),
  },
  {
    name: "remove_dataset",
    description: "Remove a dataset from the draft.",
    strict: true,
    input_schema: obj({ name: str }, ["name"]),
  },
  {
    name: "update_copy",
    description:
      "Change the business wording and display metadata of a dataset, dimension, measure or filter. Omitted fields are kept. Datasets have no label.",
    strict: true,
    input_schema: obj(
      {
        dataset: str,
        target: { type: "string", enum: ["dataset", "dimension", "measure", "filter"] },
        name: { type: "string", description: "Item name; omit when target is dataset." },
        ...copy,
        synonyms: strs,
        ...metadata,
      },
      ["dataset", "target"],
    ),
  },
  {
    name: "add_example",
    description:
      "Store a use-case idea the user accepted as an example question, on a measure or, without one, on the dataset.",
    strict: true,
    input_schema: obj({ dataset: str, measure: str, example: str }, ["dataset", "example"]),
  },
  {
    name: "update_business_profile",
    description:
      "Save what you learned about the business, for AI analysts that later answer questions on this data. Omitted fields are kept; a list you send replaces the stored list, so send it in full.",
    input_schema: obj(
      {
        summary: { type: "string", description: "What the business does, in 2–3 sentences." },
        industry: str,
        business_model: { type: "string", description: "How it makes money." },
        customers: { type: "string", description: "Who it sells to, and its main segments." },
        audience: { type: "string", description: "Who will ask the questions: roles, teams." },
        goals: {
          ...strs,
          description: "Decisions and recurring questions the data should help with.",
        },
        kpis: {
          type: "array",
          description: "The numbers they watch, with their business definition.",
          items: obj({ name: str, definition: str }, ["name", "definition"]),
        },
        glossary: {
          type: "array",
          description:
            "Business terms and what they mean here, e.g. 'active customer'. Definitions go here or in kpis, never in conventions or caveats.",
          items: obj({ term: str, meaning: str }, ["term", "meaning"]),
        },
        conventions: {
          type: "string",
          description:
            "Reporting conventions the data needs and how the team wants answers: currency, time zone, fiscal year start, week start, rounding.",
        },
        caveats: {
          ...strs,
          description:
            "Known data quirks across the data, e.g. test orders, refunds kept elsewhere. A caveat about one measure goes in that measure's description instead.",
        },
      },
      [],
    ),
  },
  {
    name: "upsert_measure",
    description:
      'Add, replace or rename one measure in a dataset, keeping the rest of the dataset; optional fields you leave out keep their current values. A base measure aggregates a supported column and can carry fixed filters (field operator value). For a column of stored aggregate states (type AggregateFunction(fn, …)), use aggregation "merge" with no filters; the function is read from the column type. A derived measure (aggregation "derived") is a formula over other measures of the same dataset, e.g. revenue - refunds. Rejected with the reasons if invalid.',
    input_schema: obj(
      {
        dataset,
        name: str,
        original_name: originalName,
        aggregation: { type: "string", enum: [...AGGREGATIONS, "derived"] },
        column: { type: "string", description: "Base measures: the column to aggregate." },
        arg_column: argColumn,
        level,
        formula: {
          type: "string",
          description: "Derived measures: arithmetic over measure names of this dataset.",
        },
        filters: {
          type: "array",
          description:
            "Base measures only: conditions every counted row meets, ANDed. Omit to keep the current ones; send [] to remove them.",
          items: obj(
            {
              field: { type: "string", description: "A dimension, filter or column name." },
              operator: { type: "string", enum: FILTER_OPERATORS },
              value: {
                description:
                  "A string, number or boolean; a list for in/notIn; [low, high] for between. Omit for isNull/isNotNull.",
              },
            },
            ["field", "operator"],
          ),
        },
        ...copy,
        synonyms: measureSynonyms,
        unit: metadata.unit,
        currency: metadata.currency,
        format: metadata.format,
      },
      ["dataset", "name", "aggregation", "label", "description", "synonyms"],
    ),
  },
  {
    name: "remove_measure",
    description: "Remove a measure. Refused while a derived measure uses it.",
    strict: true,
    input_schema: obj({ dataset, name: str }, ["dataset", "name"]),
  },
  {
    name: "upsert_dimension",
    description:
      "Add, replace or rename one dimension mapped to a supported column of the dataset's table. Optional fields you leave out keep their current values.",
    input_schema: obj(
      {
        dataset,
        name: str,
        original_name: originalName,
        ...dimensionProps,
        ...metadata,
      },
      ["dataset", ...dimensionRequired],
    ),
  },
  {
    name: "remove_dimension",
    description:
      "Remove a dimension. Refused while a filter, the time field, the tenant key or the defaults use it.",
    strict: true,
    input_schema: obj({ dataset, name: str }, ["dataset", "name"]),
  },
  {
    name: "upsert_filter",
    description:
      "Set how callers filter on one dimension. The filter is named after the dimension, and setting it marks the dimension filterable. Every filterable dimension is already filterable with its type's operators, so use this only to narrow the operators, add isNull/isNotNull, or give the filter its own label and description.",
    strict: true,
    input_schema: obj({ dataset, ...filterProps }, ["dataset", ...filterRequired]),
  },
  {
    name: "remove_filter",
    description:
      "Remove a filter's overrides. A dimension marked filterable keeps a filter with its type's operators; to stop filtering on it, set filterable false with upsert_dimension.",
    strict: true,
    input_schema: obj({ dataset, name: str }, ["dataset", "name"]),
  },
  {
    name: "upsert_relationship",
    description:
      "Add or replace a join from this dataset to another dataset in the draft, so callers can use the target's fields through it (e.g. customer.channel). belongsTo is many-to-one (orders → customer), hasMany one-to-many, hasOne one-to-one. from and to are columns or dimensions of matching type. Call check_join first: a belongsTo or hasOne is added only when its target key is unique and most keys match; otherwise the result gives the evidence to ask the user about.",
    strict: true,
    input_schema: obj(
      {
        dataset,
        name: { type: "string", description: "Path name callers use, e.g. customer." },
        kind: { type: "string", enum: RELATIONSHIP_KINDS },
        target: { type: "string", description: "The dataset joined to." },
        from: { type: "string", description: "Key in this dataset." },
        to: { type: "string", description: "Key in the target dataset." },
        queryable: { type: "boolean", description: "Whether callers may query through it." },
        user_confirmed: {
          type: "boolean",
          description:
            "Only after the user chose to join despite check_join's evidence (a repeated key or keys that don't match).",
        },
      },
      ["dataset", "name", "kind", "target", "from", "to", "queryable"],
    ),
  },
  {
    name: "remove_relationship",
    description: "Remove a relationship.",
    strict: true,
    input_schema: obj({ dataset, name: str }, ["dataset", "name"]),
  },
  {
    name: "set_access",
    description:
      "Set who can query a dataset and how its rows are scoped. tenant_column scopes every request to one tenant: requests must name a tenant (or use a tenant-bound key) and only rows whose column equals it are returned; null removes scoping. Access is always authenticated; roles and scopes narrow it (empty lists allow every credential). Omitted fields are kept.",
    input_schema: obj(
      {
        dataset,
        tenant_column: {
          type: ["string", "null"],
          description: "A string or number column holding the tenant id, or null.",
        },
        roles: strs,
        scopes: strs,
        max_rows: {
          type: ["integer", "null"],
          description: "Most rows one request may return, or null for the default.",
        },
        cache_seconds: {
          type: ["integer", "null"],
          description: "How long identical requests may be served from cache, or null.",
        },
      },
      ["dataset"],
    ),
  },
  {
    name: "set_dataset_options",
    description:
      "Set a dataset's time field, defaults, freshness, owner and query limits. Omitted fields are kept; null clears one.",
    input_schema: obj(
      {
        dataset,
        time_dimension: { type: ["string", "null"], description: "A timestamp dimension." },
        default_dimensions: { ...strs, description: "Dimensions grouped by when none are named." },
        default_time_grain: { type: ["string", "null"], enum: [...TIME_GRAINS, null] },
        freshness_max_age_seconds: {
          type: ["integer", "null"],
          description: "How stale the data may be before it counts as out of date.",
        },
        owner: { type: ["string", "null"], description: "Team or person responsible." },
        max_dimensions: { type: ["integer", "null"] },
        max_measures: { type: ["integer", "null"] },
        max_filters: { type: ["integer", "null"] },
        max_result_size: { type: ["integer", "null"] },
      },
      ["dataset"],
    ),
  },
  {
    name: "check_gates",
    description: "Check whether the draft is ready to publish and list what is missing.",
    strict: true,
    input_schema: obj({}, []),
  },
];
