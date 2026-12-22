import {
  resolveProtocolVisibleDatasetFields,
  type ProtocolFieldVisibility,
  type ProtocolVisibleDatasetFields,
} from "@hypequery/protocol";
import { datasetAllowedFilters, joinableMeasures, type AnyDataset } from "@/lib/contracts";
import type { EmbedPermissionSetDatasets, EmbedVisibleFields } from "./types";

/**
 * What one dataset exposes to an embedded end user under their permission
 * set: Core's resolver (RFC 0019), the same one the executor's data
 * plane enforces with, so the chat catalog and analyses offer exactly what
 * execution accepts.
 */
export type VisibleFields = ProtocolVisibleDatasetFields;

/** A permission set as Core's `hypequery-field-visibility` record. */
export function fieldVisibilityOf(permission: EmbedPermissionSetDatasets): ProtocolFieldVisibility {
  return { kind: "hypequery-field-visibility", version: 1, datasets: permission };
}

/**
 * The visibility record for one invocation: only the queried dataset's entry
 * and its relationship targets', which is all Core's resolver reads for it,
 * each list trimmed to the names that release actually has. Core ignores the
 * rest, so trimming changes nothing it resolves, but it keeps the executor
 * envelope as small as the schema however long the saved lists are. A
 * dataset outside the set stays absent, so it is still hidden.
 */
export function fieldVisibilityFor(
  dataset: AnyDataset,
  release: ReadonlyMap<string, AnyDataset>,
  permission: EmbedPermissionSetDatasets,
): ProtocolFieldVisibility {
  const names = [
    String(dataset.name),
    ...dataset.relationships.map((relationship) => String(relationship.target)),
  ];
  const datasets: Record<string, EmbedPermissionSetDatasets[string]> = {};
  for (const name of names) {
    const entry = Object.hasOwn(permission, name) ? permission[name] : undefined;
    const contract = release.get(name);
    if (!entry) continue;
    datasets[name] = contract
      ? {
          dimensions: within(
            entry.dimensions,
            contract.dimensions.map((field) => String(field.name)),
          ),
          measures: within(
            entry.measures,
            contract.measures.map((field) => String(field.name)),
          ),
        }
      : // Not in this release: the join can't resolve, but the entry stays
        // so the record says the same as the permission set.
        { dimensions: [], measures: [] };
  }
  return fieldVisibilityOf(datasets);
}

function within(listed: EmbedVisibleFields, existing: readonly string[]): EmbedVisibleFields {
  if (listed === "*") return "*";
  const known = new Set(existing);
  return listed.filter((name) => known.has(name));
}

/**
 * Core's resolver, with the one-hop measures (`customer.lifetimeValue`,
 * RFC 0015) it doesn't list yet among `measures`: a target measure Core takes
 * through that relationship, when the relationship is visible (its target in
 * the set and its join keys shown) and the target's own entry shows the
 * measure, as a joined dimension needs.
 */
export function visibleFieldsOf(
  dataset: AnyDataset,
  datasets: ReadonlyMap<string, AnyDataset>,
  permission: EmbedPermissionSetDatasets,
): VisibleFields | null {
  const visibility = fieldVisibilityOf(permission);
  const visible = resolveProtocolVisibleDatasetFields(dataset, datasets, visibility);
  if (!visible) return null;
  const joined = dataset.relationships.flatMap((relationship) => {
    const target = datasets.get(String(relationship.target));
    if (!target || !visible.relationships.has(String(relationship.name))) return [];
    const shown = resolveProtocolVisibleDatasetFields(target, datasets, visibility)?.measures;
    return joinableMeasures(relationship, target)
      .map((measure) => String(measure.name))
      .filter((name) => shown?.has(name))
      .map((name) => `${String(relationship.name)}.${name}`);
  });
  if (!joined.length) return visible;
  return Object.freeze({ ...visible, measures: new Set([...visible.measures, ...joined]) });
}

/**
 * What a walk records past its depth limit: no field is named this, so a
 * body nested deeper than the check reads fails it rather than passing
 * unread.
 */
const TOO_DEEP = "\u0000nested-too-deep";

/**
 * How deep the walks below go. They count arrays and objects alike, where
 * Core counts only expression nodes (at most 16 deep), so this leaves room
 * for every expression Core accepts: two levels per node, and the body's own.
 */
const MAX_WALK_DEPTH = 40;

function references(node: unknown, into: string[], depth = 0) {
  if (depth > MAX_WALK_DEPTH) {
    into.push(TOO_DEEP);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) references(item, into, depth + 1);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  if (record.kind === "reference" && typeof record.name === "string") into.push(record.name);
  for (const value of Object.values(record)) references(value, into, depth + 1);
}

/** The measure and dimension names a body's RFC 0026 calculations, `limitBy` and `other` read. */
function calculationNames(source: Record<string, unknown>) {
  const measures: unknown[] = [];
  const dimensions: unknown[] = [];
  const filters: unknown[] = [];
  const outputs = new Set<string>();
  const calculations = Array.isArray(source.calculations) ? source.calculations : [];
  for (const entry of calculations) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.name === "string") outputs.add(record.name);
    for (const [kind, body] of Object.entries(record)) {
      if (kind === "name" || typeof body !== "object" || body === null) continue;
      const spec = body as Record<string, unknown>;
      measures.push(spec.measure);
      if (Array.isArray(spec.measures)) measures.push(...spec.measures);
      // A nested calculation's grain names dimensions the query needn't select (RFC 0032).
      for (const key of ["within", "of", "grain"] as const)
        if (Array.isArray(spec[key])) dimensions.push(...spec[key]);
      if (spec.where !== undefined) filters.push(spec.where);
      // A formula's string arguments name selected measures or other calculations.
      if (kind === "formula") measures.push(...formulaNames(spec));
    }
  }
  const limitBy = source.limitBy as { by?: unknown } | undefined;
  if (Array.isArray(limitBy?.by)) dimensions.push(...limitBy.by);
  const other = source.other as { dimension?: unknown; measure?: unknown } | undefined;
  if (other) {
    dimensions.push(other.dimension);
    measures.push(other.measure);
  }
  return { measures, dimensions, filters, outputs };
}

function formulaNames(node: unknown, depth = 0): unknown[] {
  if (depth > 16) return [TOO_DEEP];
  if (typeof node !== "object" || node === null) return [];
  const args = (node as { args?: unknown }).args;
  if (!Array.isArray(args)) return [];
  return args.flatMap((arg) =>
    typeof arg === "string" ? [arg] : typeof arg === "number" ? [] : formulaNames(arg, depth + 1),
  );
}

/**
 * A dataset's implied filters, as Core's `protocolFilterCapabilities` makes
 * them: each filterable local dimension that no declared filter of the same
 * name replaces. A query may filter on one by its dimension's name; under a
 * permission set, only when that dimension is visible (the time field
 * included, which is how chat answers narrow to "last 12 months").
 */
export function impliedFilterNames(dataset: AnyDataset): ReadonlySet<string> {
  const declared = new Set(datasetAllowedFilters(dataset).map((filter) => String(filter.name)));
  return new Set(
    dataset.dimensions
      .filter((dimension) => dimension.filterable && !declared.has(String(dimension.name)))
      .map((dimension) => String(dimension.name)),
  );
}

/**
 * Whether a query body names only fields the end user may see, for checking
 * stored analysis tiles. Execution doesn't rely on it: the executor's data
 * plane refuses hidden fields itself, and this accepts exactly what that
 * accepts. Fails closed on what it can't place: a segment this user may not
 * apply (one over a hidden dimension, or any on a contract 2 dataset), a time
 * key that isn't a visible dimension, and a calculation, `limitBy` or `other`
 * over a hidden field.
 */
export function queryUsesOnlyVisibleFields(
  body: unknown,
  visible: VisibleFields,
  /** The dataset's `impliedFilterNames`: filters on a visible one are the user's to use. */
  impliedFilters: ReadonlySet<string>,
): boolean {
  if (typeof body !== "object" || body === null) return true;
  const source = body as Record<string, unknown>;
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  if (!strings(source.dimensions).every((name) => visible.dimensions.has(name))) return false;
  if (!strings(source.measures).every((name) => visible.measures.has(name))) return false;
  const segments = visible.segments ?? new Set<string>();
  if (Array.isArray(source.segments) && !source.segments.every((name) => segments.has(name)))
    return false;
  const calculated = calculationNames(source);
  const selectable = (name: unknown) =>
    typeof name === "string" && (visible.measures.has(name) || calculated.outputs.has(name));
  if (!calculated.measures.every((name) => name === undefined || selectable(name))) return false;
  if (
    !calculated.dimensions.every(
      (name) =>
        typeof name === "string" &&
        (name === "period" ? visible.timeField : visible.dimensions.has(name)),
    )
  )
    return false;
  const order = Array.isArray(source.orderBy)
    ? source.orderBy.map((entry) => (entry as { field?: unknown })?.field)
    : [];
  for (const field of order) {
    if (typeof field !== "string") continue;
    if (
      field === "period" ? !visible.timeField : !visible.dimensions.has(field) && !selectable(field)
    )
      return false;
  }
  if ((source.by !== undefined || source.fill === true) && !visible.timeField) return false;
  // A time key is a dimension of the dataset (RFC 0029); it must be one this user sees.
  if (source.timeKey !== undefined) {
    if (typeof source.timeKey !== "string" || !visible.dimensions.has(source.timeKey)) return false;
  }
  const filterRefs: string[] = [];
  references([source.filters, ...calculated.filters], filterRefs);
  // Flat `{field, operator, value}` filters (and their and/or/not groups) name fields directly.
  flatFilterFields([source.filters, ...calculated.filters], filterRefs);
  // As Core's data plane: a visible declared filter, a visible implied one (a filterable
  // dimension, by its name), or a visible joined dimension.
  return filterRefs.every(
    (name) =>
      visible.filters.has(name) ||
      (impliedFilters.has(name) && visible.dimensions.has(name)) ||
      (name.includes(".") && visible.dimensions.has(name)),
  );
}

function flatFilterFields(node: unknown, into: string[], depth = 0) {
  if (depth > MAX_WALK_DEPTH) {
    into.push(TOO_DEEP);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) flatFilterFields(item, into, depth + 1);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const record = node as Record<string, unknown>;
  if (typeof record.field === "string" && "operator" in record) into.push(record.field);
  for (const key of ["and", "or"] as const) flatFilterFields(record[key], into, depth + 1);
  flatFilterFields(record.not, into, depth + 1);
}
