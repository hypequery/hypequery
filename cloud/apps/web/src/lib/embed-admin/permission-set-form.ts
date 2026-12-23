import type {
  EmbedLimits,
  EmbedModelTier,
  EmbedStoredPermissionDatasets,
  EmbedVisibleFields,
} from "@/lib/embed-access/types";
import type { CatalogDataset } from "./field-catalog";

/** One kind of field in the editor: every field (including ones added later), or a chosen few. */
export type FieldSelection = { readonly all: boolean; readonly selected: readonly string[] };

export type DatasetSelection = {
  readonly included: boolean;
  readonly dimensions: FieldSelection;
  readonly measures: FieldSelection;
};

/** The permission set editor's values. */
export type PermissionSetFormValues = {
  name: string;
  label: string;
  /** Every published dataset with all its fields, now and later; `datasets` is then ignored. */
  allDatasets: boolean;
  datasets: Record<string, DatasetSelection>;
  starterPrompts: string[];
  allowExport: boolean;
  showQuery: boolean;
  modelTier: EmbedModelTier;
  limits: EmbedLimits;
};

/** A permission set as the API returns it. */
export type StoredPermissionSet = {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  /** `"*"`: every published dataset, including ones published later. */
  readonly datasets: EmbedStoredPermissionDatasets;
  readonly starterPrompts: readonly string[];
  readonly allowExport: boolean;
  readonly showQuery: boolean;
  readonly modelTier: EmbedModelTier;
  readonly limits: EmbedLimits;
  readonly revision: number;
};

export const DEFAULT_LIMITS: EmbedLimits = {
  messagesPerUserPerDay: 50,
  messagesPerTenantPerDay: 1_000,
};

const selection = (fields: EmbedVisibleFields | undefined): FieldSelection =>
  fields === "*" ? { all: true, selected: [] } : { all: false, selected: [...(fields ?? [])] };

const hidden: DatasetSelection = {
  included: false,
  dimensions: { all: true, selected: [] },
  measures: { all: true, selected: [] },
};

/**
 * Editor values for a permission set, or for a new one. Every published
 * dataset gets an entry; datasets the set names that are no longer published
 * keep theirs, so saving doesn't silently drop them.
 */
export function permissionSetFormValues(
  stored: StoredPermissionSet | null,
  catalog: readonly CatalogDataset[],
): PermissionSetFormValues {
  const datasets: Record<string, DatasetSelection> = {};
  for (const dataset of catalog) datasets[dataset.name] = hidden;
  const listed = stored?.datasets === "*" ? {} : (stored?.datasets ?? {});
  for (const [name, fields] of Object.entries(listed)) {
    datasets[name] = {
      included: true,
      dimensions: selection(fields.dimensions),
      measures: selection(fields.measures),
    };
  }
  return {
    name: stored?.name ?? "",
    label: stored?.label ?? "",
    allDatasets: stored?.datasets === "*",
    datasets,
    starterPrompts: [...(stored?.starterPrompts ?? [])],
    allowExport: stored?.allowExport ?? false,
    showQuery: stored?.showQuery ?? true,
    modelTier: stored?.modelTier ?? "standard",
    limits: { ...(stored?.limits ?? DEFAULT_LIMITS) },
  };
}

const visibleFields = (fields: FieldSelection): EmbedVisibleFields =>
  fields.all ? "*" : [...new Set(fields.selected)].sort();

/** The API body for the editor's values: included datasets only, blank prompts dropped. */
export function permissionSetPayload(values: PermissionSetFormValues) {
  const datasets: Record<string, { dimensions: EmbedVisibleFields; measures: EmbedVisibleFields }> =
    {};
  for (const [name, dataset] of Object.entries(values.datasets)) {
    if (!dataset.included) continue;
    datasets[name] = {
      dimensions: visibleFields(dataset.dimensions),
      measures: visibleFields(dataset.measures),
    };
  }
  return {
    label: values.label.trim(),
    datasets: values.allDatasets ? ("*" as const) : datasets,
    starterPrompts: values.starterPrompts.map((prompt) => prompt.trim()).filter(Boolean),
    allowExport: values.allowExport,
    showQuery: values.showQuery,
    modelTier: values.modelTier,
    limits: values.limits,
  };
}

/**
 * What a selection actually lets an end user see of a dataset, by the rules
 * Core's resolver enforces at execution (RFC 0019), so the editor never counts
 * a field as shown that the data plane would hide:
 * - a measure needs every measure it is computed from, and a window or shift
 *   measure (contract 3) the time field too;
 * - a segment (contract 3) needs every dimension its condition reads;
 * - the time field counts as visible only as a visible dimension.
 */
export function effectiveSelection(
  selection: DatasetSelection,
  dataset: CatalogDataset | undefined,
) {
  const pick = (fields: FieldSelection, published: readonly { name: string }[]) =>
    new Set(
      selection.included
        ? published
            .map((field) => field.name)
            .filter((name) => fields.all || fields.selected.includes(name))
        : [],
    );
  const dimensions = pick(selection.dimensions, dataset?.dimensions ?? []);
  const listed = pick(selection.measures, dataset?.measures ?? []);
  const timeField = dataset?.timeField !== undefined && dimensions.has(dataset.timeField);
  const byName = new Map((dataset?.measures ?? []).map((measure) => [measure.name, measure]));
  const decided = new Map<string, boolean>();
  const visible = (name: string, path: ReadonlySet<string>): boolean => {
    const known = decided.get(name);
    if (known !== undefined) return known;
    const measure = byName.get(name);
    const result =
      measure !== undefined &&
      listed.has(name) &&
      !path.has(name) &&
      (measure.needsTimeField !== true || timeField) &&
      (measure.measures ?? []).every((input) => visible(input, new Set([...path, name])));
    decided.set(name, result);
    return result;
  };
  const measures = new Set([...byName.keys()].filter((name) => visible(name, new Set())));
  const segments = new Set(
    (dataset?.segments ?? [])
      .filter((segment) => segment.dimensions.every((name) => dimensions.has(name)))
      .map((segment) => segment.name),
  );
  return {
    dimensions,
    measures,
    segments,
    timeField,
    /** Measures the selection lists that stay hidden, because what they need is hidden. */
    blockedMeasures: [...listed].filter((name) => !measures.has(name)),
  };
}

/** How many of a dataset's published fields the selection shows, and hides. */
export function selectionCounts(selection: DatasetSelection, dataset: CatalogDataset | undefined) {
  const effective = effectiveSelection(selection, dataset);
  const count = (shown: ReadonlySet<string>, published: readonly { name: string }[]) => ({
    shown: shown.size,
    hidden: published.length - shown.size,
  });
  return {
    dimensions: count(effective.dimensions, dataset?.dimensions ?? []),
    measures: count(effective.measures, dataset?.measures ?? []),
    segments: count(effective.segments, dataset?.segments ?? []),
  };
}

/**
 * A short summary of what a stored permission set exposes, for the list:
 * dataset count, and whether any field is hidden.
 */
export function permissionSetSummary(
  datasets: EmbedStoredPermissionDatasets,
  catalog: readonly CatalogDataset[],
) {
  if (datasets === "*") {
    return { datasets: catalog.length, unpublished: [] as string[], narrowed: false, all: true };
  }
  const names = Object.keys(datasets);
  const published = new Set(catalog.map((dataset) => dataset.name));
  const narrowed = names.some(
    (name) => datasets[name]!.dimensions !== "*" || datasets[name]!.measures !== "*",
  );
  return {
    datasets: names.length,
    unpublished: names.filter((name) => !published.has(name)),
    narrowed,
    all: false,
  };
}

export type PermissionSetPayload = ReturnType<typeof permissionSetPayload>;
