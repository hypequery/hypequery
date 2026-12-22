import { moveFieldFilter, withoutFieldFilters } from "../contract/field-filters";
import { rowResolutionFor } from "@hypequery/onboard-engine/row-resolution";
import {
  isProtocolNullCheckOperator,
  type ProtocolDatasetDimension,
  type ProtocolDatasetFilter,
  type ProtocolDatasetMeasure,
  type ProtocolDatasetRelationship,
  type ProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentDatasetAnyVersion,
  type ProtocolEndpointPolicy,
  type ProtocolExpression,
} from "@hypequery/protocol";
import {
  protocolTypeOf,
  type DiscoveredSchema,
  type DiscoveredTable,
} from "@hypequery/onboard-engine/introspection";
import {
  findTupleElement,
  isTupleElementField,
  tupleElementSource,
} from "@hypequery/onboard-engine/tuple-elements";
import { compileDerivedFormula } from "../contract/derived-formula";
import { assistantDependentLabels, dimensionDependents } from "../contract/dimension-dependencies";
import { supportedTable } from "../checks/supported-table";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import type { MeasureFilterInput, SemanticDraftToolName, ToolInput } from "./tool-inputs";
import {
  type AnyMeasure,
  datasetAllowedFilters,
  type DraftContract,
  type DraftDataset,
  isBaseMeasure,
  isDerivedMeasure,
  isTimeMeasure,
  withAllowedFilters,
} from "@/lib/contracts";

/**
 * New datasets require authentication. Subsequent assistant edits preserve the
 * access, tenant and limits configured by a Developer in the draft editor.
 */
function chatEndpoint(dataset: string): ProtocolEndpointPolicy {
  return {
    access: { kind: "authenticated", roles: [], scopes: [] },
    tenant: { kind: "not-required" },
    path: `/api/analytics/datasets/${dataset}/query`,
  };
}

/** Drops undefined keys: the protocol rejects nothing for them, but they are noise in JSON. */
export function compact<T extends object>(value: T) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

/** The protocol rejects duplicate synonyms/examples; empty lists are left out. */
export const unique = (values: readonly string[] | undefined) =>
  values?.length ? [...new Set(values)] : undefined;

/** A setting the call left out keeps `current`; null clears it. */
const keep = <T>(value: T | null | undefined, current: T | undefined) =>
  value === undefined ? current : (value ?? undefined);

type DimensionRead = {
  type: ProtocolDatasetDimension["type"];
  source: ProtocolDatasetDimension["source"];
};
/** A dimension from the call; optional fields it leaves out keep `previous`'s values. */
function dimensionFrom(
  input: Pick<
    ToolInput<"upsert_dimension">,
    "name" | "filterable" | "groupable" | "label" | "description" | "synonyms"
  > &
    Partial<
      Pick<
        ToolInput<"upsert_dimension">,
        "unit" | "currency" | "format" | "timezone" | "sensitivity"
      >
    >,
  read: DimensionRead,
  previous?: ProtocolDatasetDimension,
): ProtocolDatasetDimension {
  return compact({
    name: input.name,
    type: read.type,
    source: read.source,
    filterable: input.filterable,
    groupable: input.groupable,
    label: input.label,
    description: input.description,
    synonyms: unique(input.synonyms) ?? previous?.synonyms,
    examples: previous?.examples,
    unit: input.unit ?? previous?.unit,
    currency: input.currency ?? previous?.currency,
    format: input.format ?? previous?.format,
    timezone: input.timezone ?? previous?.timezone,
    sensitivity: input.sensitivity ?? previous?.sensitivity,
  });
}

/** A filter override named after its dimension; synonyms left out keep `previous`'s. */
function filterFrom(
  input: Pick<
    ToolInput<"upsert_filter">,
    "dimension" | "operators" | "label" | "description" | "synonyms"
  >,
  previous?: ProtocolDatasetFilter,
): ProtocolDatasetFilter {
  return compact({
    name: input.dimension,
    field: input.dimension,
    operators: [...new Set(input.operators)],
    label: input.label,
    description: input.description,
    synonyms: unique(input.synonyms) ?? previous?.synonyms,
  });
}

export function buildDataset(
  input: ToolInput<"upsert_dataset">,
  schema: DiscoveredSchema,
  existing: ProtocolDeploymentDatasetAnyVersion | undefined,
): DraftDataset | string {
  const table = supportedTable(schema, input.table);
  if (!table) return `"${input.table}" is not a supported table.`;

  const dimensions: ProtocolDatasetDimension[] = [];
  for (const dimension of input.dimensions) {
    const read = dimensionSource(table, dimension.column);
    if (typeof read === "string") return read;
    dimensions.push(dimensionFrom(dimension, read));
  }

  const measures: ProtocolDatasetMeasure[] = input.measures.map((measure) => {
    const previous = existing?.measures.find((item) => item.name === measure.name);
    // Fixed filters survive while the measure still aggregates the same column the same way.
    const same =
      previous &&
      isBaseMeasure(previous) &&
      previous.aggregation === measure.aggregation &&
      previous.field === measure.column;
    return compact({
      name: measure.name,
      aggregation: measure.aggregation,
      field: measure.column,
      argField: measure.arg_column,
      level: measure.level,
      filters: same ? [...previous.filters] : [],
      label: measure.label,
      description: measure.description,
      synonyms: unique(measure.synonyms),
      examples: previous?.examples ? [...previous.examples] : undefined,
      unit: measure.unit,
      currency: measure.currency,
      format: measure.format,
    });
  });

  const filters = input.filters.map((filter) => filterFrom(filter));

  // Replacing a dataset keeps what this tool does not describe: its joins,
  // tenant scoping, access, limits, freshness and owner, and defaults that
  // still name its dimensions.
  const kept = new Set(dimensions.map((dimension) => dimension.name as string));
  const defaults = existing?.defaults;
  // Built in the contract 3 shape drafts are edited in, whichever shape it had.
  const {
    filters: _filters,
    allowedFilters: _allowedFilters,
    ...rest
  } = (existing ?? {}) as Record<string, unknown>;
  void _filters;
  void _allowedFilters;
  return compact({
    ...(rest as Partial<DraftDataset>),
    name: input.name,
    description: input.description,
    synonyms: unique(input.synonyms),
    examples: existing?.examples ? [...existing.examples] : undefined,
    owner: existing?.owner,
    source: table.name,
    // Versioned engines are read as their current rows; set from the table, not the model.
    rowResolution: rowResolutionFor(table),
    freshness: existing?.freshness,
    defaults:
      defaults && (defaults.dimensions ?? []).every((name) => kept.has(name))
        ? defaults
        : undefined,
    tenant: existing?.tenant ?? { kind: "not-required" as const },
    timeField: input.time_dimension,
    dimensions,
    measures,
    allowedFilters: filters,
    relationships: existing?.relationships ? [...existing.relationships] : [],
    limits: existing?.limits,
    endpoint: existing ? existing.endpoint : chatEndpoint(input.name),
  });
}

type Dataset = ProtocolDeploymentDatasetAnyVersion;
/** A dataset after an edit, or why the edit can't apply. */
type Edited = Dataset | string;

/**
 * Replaces the item called `originalName` (or `item.name`) in place, or
 * appends it. A rename onto another item's name is refused.
 */
function upsertItem<T extends { readonly name: string }>(
  items: readonly T[],
  item: T,
  originalName: string | undefined,
  kind: string,
): T[] | string {
  const from = originalName ?? item.name;
  const index = items.findIndex((existing) => existing.name === from);
  if (originalName !== undefined && index === -1) return `No ${kind} "${originalName}".`;
  if (items.some((existing, i) => existing.name === item.name && i !== index))
    return `There is already a ${kind} called "${item.name}".`;
  const next = [...items];
  if (index === -1) next.push(item);
  else next[index] = item;
  return next;
}

function withoutItem<T extends { readonly name: string }>(
  items: readonly T[],
  name: string,
  kind: string,
): T[] | string {
  return items.some((item) => item.name === name)
    ? items.filter((item) => item.name !== name)
    : `No ${kind} "${name}".`;
}

const derivedUsers = (dataset: Dataset, measure: string) =>
  dataset.measures.filter(
    (item) =>
      (isDerivedMeasure(item) && item.uses.some((use) => use.measure === measure)) ||
      (isTimeMeasure(item) && item.measure === measure),
  );

/** What a dimension reads: a supported column, or a named tuple element given as `column.element`. */
function dimensionSource(table: DiscoveredTable, column: string): DimensionRead | string {
  if (isTupleElementField(column)) {
    const element = findTupleElement(table.columns, column);
    return element
      ? { type: element.type, source: tupleElementSource(column, element.type) }
      : `"${column}" is not a named tuple element of ${table.name}.`;
  }
  const found = table.columns.find((item) => item.name === column && item.supported);
  const type = found && protocolTypeOf(found.type);
  return type
    ? { type, source: { kind: "column" as const, column } }
    : `"${column}" is not a supported column of ${table.name}.`;
}

/** The supported table a dataset reads, or why its columns can't be edited here. */
function datasetTable(schema: DiscoveredSchema, dataset: Dataset) {
  const source = tableSourceOf(dataset);
  if (source === undefined)
    return `${dataset.name} reads a SQL source, which can only be edited in code.`;
  return supportedTable(schema, source) ?? `The table "${source}" is not available in the schema.`;
}

function supportedColumn(schema: DiscoveredSchema, dataset: Dataset, column: string) {
  const table = datasetTable(schema, dataset);
  if (typeof table === "string") return table;
  const found = table.columns.find((item) => item.name === column && item.supported);
  const type = found && protocolTypeOf(found.type);
  return type ? { column: found, type } : `"${column}" is not a supported column of ${table.name}.`;
}

function measureFilterExpression(filter: MeasureFilterInput): ProtocolExpression {
  const left = { kind: "reference", name: filter.field } as const;
  // A null check has no right side (RFC 0023).
  if (isProtocolNullCheckOperator(filter.operator))
    return { kind: "comparison", operator: filter.operator, left };
  return {
    kind: "comparison",
    operator: filter.operator,
    left,
    right: {
      kind: "literal",
      value: Array.isArray(filter.value)
        ? { $hypequery: { type: "array", version: 1, values: filter.value } }
        : // The input schema requires a value for every other operator.
          filter.value!,
    },
  };
}

function buildMeasure(
  input: ToolInput<"upsert_measure">,
  previous: AnyMeasure | undefined,
): AnyMeasure | string {
  // Optional fields the call leaves out keep their current values.
  const meta = {
    label: input.label,
    description: input.description,
    synonyms: unique(input.synonyms),
    examples: previous?.examples ? [...previous.examples] : undefined,
    unit: input.unit ?? previous?.unit,
    currency: input.currency ?? previous?.currency,
    format: input.format ?? previous?.format,
  };
  if (input.aggregation === "derived") {
    if (input.formula === undefined) return "A derived measure needs a formula.";
    if (input.column !== undefined || input.arg_column !== undefined || input.filters?.length)
      return "A derived measure has a formula, not a column or filters.";
    const compiled = compileDerivedFormula(input.formula);
    if (!compiled.ok) return `The formula is not valid: ${compiled.issues.join("; ")}`;
    if (compiled.uses.some((use) => use.measure === input.name))
      return "A derived measure cannot use itself.";
    return compact({
      kind: "derived" as const,
      name: input.name,
      uses: compiled.uses,
      expression: compiled.expression,
      ...meta,
    });
  }
  if (input.formula !== undefined) return "Only derived measures have a formula.";
  if (input.column === undefined) return `A ${input.aggregation} measure needs a column.`;
  return compact({
    name: input.name,
    aggregation: input.aggregation,
    field: input.column,
    argField: input.arg_column,
    level: input.level,
    filters: input.filters
      ? input.filters.map(measureFilterExpression)
      : previous && isBaseMeasure(previous)
        ? [...previous.filters]
        : [],
    ...meta,
  });
}

/** The granular edits: one item or setting of one dataset at a time. */
export function editDataset(
  name: SemanticDraftToolName,
  input: unknown,
  dataset: Dataset,
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): Edited {
  switch (name) {
    case "upsert_measure": {
      const data = input as ToolInput<"upsert_measure">;
      const from = data.original_name ?? data.name;
      if (data.original_name !== undefined && data.original_name !== data.name) {
        const users = derivedUsers(dataset, data.original_name);
        if (users.length)
          return `"${data.original_name}" is used by "${users[0]!.name}". Update that formula before renaming it.`;
      }
      const measure = buildMeasure(
        data,
        dataset.measures.find((item) => item.name === from),
      );
      if (typeof measure === "string") return measure;
      const measures = upsertItem<AnyMeasure>(
        dataset.measures,
        measure,
        data.original_name,
        "measure",
      );
      return typeof measures === "string" ? measures : ({ ...dataset, measures } as Dataset);
    }
    case "remove_measure": {
      const data = input as ToolInput<"remove_measure">;
      const users = derivedUsers(dataset, data.name);
      if (users.length)
        return `"${data.name}" is used by "${users[0]!.name}". Update that formula before removing it.`;
      const measures = withoutItem<AnyMeasure>(dataset.measures, data.name, "measure");
      return typeof measures === "string" ? measures : ({ ...dataset, measures } as Dataset);
    }
    case "upsert_dimension": {
      const data = input as ToolInput<"upsert_dimension">;
      if (data.original_name !== undefined && data.original_name !== data.name) {
        const users = assistantDependentLabels(
          dimensionDependents(contract, dataset.name, data.original_name),
        );
        if (users.length)
          return `"${data.original_name}" is used by ${users.join(", ")}. Update those before renaming it.`;
      }
      const table = datasetTable(schema, dataset);
      if (typeof table === "string") return table;
      const read = dimensionSource(table, data.column);
      if (typeof read === "string") return read;
      const previous = dataset.dimensions.find(
        (item) => item.name === (data.original_name ?? data.name),
      );
      const dimension = dimensionFrom(data, read, previous);
      const dimensions = upsertItem(dataset.dimensions, dimension, data.original_name, "dimension");
      if (typeof dimensions === "string") return dimensions;
      const moved = withAllowedFilters(
        dataset,
        moveFieldFilter(dataset, previous?.name ?? "", data.name),
      );
      return withAllowedFilters(
        { ...moved, dimensions },
        data.filterable ? datasetAllowedFilters(moved) : withoutFieldFilters(moved, data.name),
      );
    }
    case "remove_dimension": {
      const data = input as ToolInput<"remove_dimension">;
      const users = assistantDependentLabels(
        dimensionDependents(contract, dataset.name, data.name),
      );
      if (users.length)
        return `"${data.name}" is used by ${users.join(", ")}. Update those before removing it.`;
      const dimensions = withoutItem(dataset.dimensions, data.name, "dimension");
      return typeof dimensions === "string"
        ? dimensions
        : withAllowedFilters({ ...dataset, dimensions }, moveFieldFilter(dataset, data.name, null));
    }
    case "upsert_filter": {
      const data = input as ToolInput<"upsert_filter">;
      if (!dataset.dimensions.some((item) => item.name === data.dimension))
        return `No dimension "${data.dimension}" in ${dataset.name}.`;
      const previous = datasetAllowedFilters(dataset).find((item) => item.name === data.dimension);
      const filter = filterFrom(data, previous);
      const filters = upsertItem(datasetAllowedFilters(dataset), filter, undefined, "filter");
      if (typeof filters === "string") return filters;
      // A filter makes its dimension filterable; other names for it fold into this one.
      return withAllowedFilters(
        {
          ...dataset,
          dimensions: dataset.dimensions.map((item) =>
            item.name === data.dimension ? { ...item, filterable: true } : item,
          ),
        },
        filters.filter((item) => item.field !== data.dimension || item.name === data.dimension),
      );
    }
    case "remove_filter": {
      const data = input as ToolInput<"remove_filter">;
      const filters = withoutItem(datasetAllowedFilters(dataset), data.name, "filter");
      return typeof filters === "string" ? filters : withAllowedFilters(dataset, filters);
    }
    case "upsert_relationship": {
      const data = input as ToolInput<"upsert_relationship">;
      if (!contract.datasets.some((item) => item.name === data.target))
        return `No dataset "${data.target}" to join to. Add it first.`;
      const relationship: ProtocolDatasetRelationship = {
        name: data.name,
        kind: data.kind,
        target: data.target,
        from: data.from,
        to: data.to,
        queryable: data.queryable,
      };
      const relationships = upsertItem(
        dataset.relationships,
        relationship,
        undefined,
        "relationship",
      );
      return typeof relationships === "string" ? relationships : { ...dataset, relationships };
    }
    case "remove_relationship": {
      const data = input as ToolInput<"remove_relationship">;
      const relationships = withoutItem(dataset.relationships, data.name, "relationship");
      return typeof relationships === "string" ? relationships : { ...dataset, relationships };
    }
    case "set_access": {
      const data = input as ToolInput<"set_access">;
      const endpoint = dataset.endpoint ?? chatEndpoint(dataset.name);
      let tenant = dataset.tenant;
      let endpointTenant = endpoint.tenant;
      if (data.tenant_column === null) {
        tenant = { kind: "not-required" };
        endpointTenant = { kind: "not-required" };
      } else if (data.tenant_column !== undefined) {
        const found = supportedColumn(schema, dataset, data.tenant_column);
        if (typeof found === "string") return found;
        tenant = { kind: "required", field: data.tenant_column };
        endpointTenant = { kind: "required", mode: "auto-inject", column: data.tenant_column };
      }
      const access = endpoint.access.kind === "authenticated" ? endpoint.access : undefined;
      return {
        ...dataset,
        tenant,
        endpoint: compact({
          ...endpoint,
          access: {
            kind: "authenticated" as const,
            roles: data.roles ? [...new Set(data.roles)] : (access?.roles ?? []),
            scopes: data.scopes ? [...new Set(data.scopes)] : (access?.scopes ?? []),
          },
          tenant: endpointTenant,
          maxLimit: keep(data.max_rows, endpoint.maxLimit),
          cacheTtlMs: keep(
            data.cache_seconds === undefined || data.cache_seconds === null
              ? data.cache_seconds
              : data.cache_seconds * 1_000,
            endpoint.cacheTtlMs,
          ),
        }),
      };
    }
    case "set_dataset_options": {
      const data = input as ToolInput<"set_dataset_options">;
      const has = (dimension: string) => dataset.dimensions.some((item) => item.name === dimension);
      if (data.time_dimension && !has(data.time_dimension))
        return `No dimension "${data.time_dimension}" in ${dataset.name}.`;
      const missing = data.default_dimensions?.find((dimension) => !has(dimension));
      if (missing) return `No dimension "${missing}" in ${dataset.name}.`;
      const defaults = compact({
        dimensions: data.default_dimensions?.length
          ? [...new Set(data.default_dimensions)]
          : data.default_dimensions
            ? undefined
            : dataset.defaults?.dimensions,
        timeGrain: keep(data.default_time_grain, dataset.defaults?.timeGrain),
      });
      const limits = compact({
        maxDimensions: keep(data.max_dimensions, dataset.limits?.maxDimensions),
        maxMeasures: keep(data.max_measures, dataset.limits?.maxMeasures),
        maxFilters: keep(data.max_filters, dataset.limits?.maxFilters),
        maxResultSize: keep(data.max_result_size, dataset.limits?.maxResultSize),
      });
      const maxAge = keep(data.freshness_max_age_seconds, dataset.freshness?.maxAgeSeconds);
      // compact drops the settings cleared to undefined.
      return compact({
        ...dataset,
        owner: keep(data.owner, dataset.owner),
        freshness: maxAge === undefined ? undefined : { maxAgeSeconds: maxAge },
        defaults: Object.keys(defaults).length ? defaults : undefined,
        timeField: keep(data.time_dimension, dataset.timeField),
        limits: Object.keys(limits).length ? limits : undefined,
      }) as Dataset;
    }
    default:
      return `Unknown tool "${name}".`;
  }
}

export const DATASET_EDITS = new Set<SemanticDraftToolName>([
  "upsert_measure",
  "remove_measure",
  "upsert_dimension",
  "remove_dimension",
  "upsert_filter",
  "remove_filter",
  "upsert_relationship",
  "remove_relationship",
  "set_access",
  "set_dataset_options",
]);

export function replaceDataset(
  contract: DraftContract,
  name: string,
  next: ProtocolDeploymentDatasetAnyVersion | null,
): DraftContract {
  const index = contract.datasets.findIndex((dataset) => dataset.name === name);
  const datasets = [...contract.datasets];
  // An edit of a draft's dataset keeps its contract 3 shape (`withAllowedFilters`).
  const replacement = next === null ? null : (next as DraftDataset);
  if (replacement === null) datasets.splice(index, 1);
  else if (index === -1) datasets.push(replacement);
  else datasets[index] = replacement;
  return { ...contract, datasets };
}
