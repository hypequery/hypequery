/**
 * The RFC 0015 relationship-measure rule, decided from the contract alone.
 *
 * A query may select `<relationship>.<measure>` when the datasets planner
 * could plan it: one hop over a queryable, to-one relationship, to a base
 * aggregate the join cannot inflate. This mirrors `@hypequery/datasets`'
 * `resolveRelationshipMeasure`, so a gateway accepts exactly what the
 * executor will run and refuses the rest before execution.
 */

import { datasetAllowedFilters } from '@hypequery/protocol';
import type {
  ProtocolDatasetRelationship,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolExpression,
} from '@hypequery/protocol';
import { protocolFilterLeaves } from './filter-leaves.js';

/** Aggregations a repeated target row cannot change (RFC 0015, "Duplicate sensitivity"). */
const DUPLICATE_INSENSITIVE: ReadonlySet<string> = new Set([
  'countDistinct', 'approxCountDistinct', 'min', 'max', 'argMax', 'argMin',
]);

interface MeasureShape {
  readonly name: unknown;
  readonly kind?: string;
  readonly aggregation?: string;
  readonly field?: unknown;
  readonly argField?: unknown;
  readonly sql?: unknown;
  readonly filters?: readonly ProtocolExpression[];
}

/** A selectable relationship measure, or why it is not one. */
export type RelationshipMeasureResolution =
  | { readonly ok: true; readonly relationship: string; readonly measure: string }
  | { readonly ok: false; readonly reason: string };

/** Why a target measure cannot be selected through `relationship`, or undefined when it can. */
export function relationshipMeasureRefusal(
  relationship: ProtocolDatasetRelationship,
  target: ProtocolDeploymentDatasetAnyVersion,
  measure: MeasureShape,
): string | undefined {
  const name = `${String(relationship.name)}.${String(measure.name)}`;
  if (relationship.kind === 'hasMany') return `Measure "${name}" cannot traverse hasMany: it would fan out aggregates.`;
  if (measure.kind !== undefined || measure.aggregation === undefined) {
    return `Measure "${name}" must reference a base aggregate; derived, window, and shift measures are not selectable through relationships.`;
  }
  if (measure.aggregation === 'merge') {
    return `Measure "${name}" cannot merge aggregate states through a relationship. Query the target dataset directly.`;
  }
  if (relationship.kind === 'belongsTo' && !DUPLICATE_INSENSITIVE.has(measure.aggregation)) {
    return `Measure "${name}" cannot use ${measure.aggregation} through belongsTo: repeated target rows would inflate it. Use a duplicate-insensitive measure or query the target dataset.`;
  }
  // A measure filter may name a declared filter, which reads its field.
  const named = new Map(datasetAllowedFilters(target).map(filter => [String(filter.name), String(filter.field)]));
  const referenced = [
    measure.field,
    measure.argField,
    ...(measure.filters ?? []).flatMap((expression, index) => protocolFilterLeaves(expression, `$[${index}]`))
      .map(({ expression }) => (
        expression.kind === 'comparison' && expression.left.kind === 'reference' ? String(expression.left.name) : undefined
      ))
      .map(field => (field === undefined ? undefined : named.get(field) ?? field)),
  ].filter((field): field is string => field !== undefined && field !== null).map(String);
  // The target's own relationship field would be a second hop.
  if (referenced.some(field => field.includes('.'))) {
    return `Measure "${name}" reads the target's own relationship, which would be a second hop. Query the target dataset directly.`;
  }
  const sqlDimensions = new Set(target.dimensions
    .filter(dimension => dimension.source.kind !== 'column')
    .map(dimension => String(dimension.name)));
  if (measure.sql !== undefined || referenced.some(field => sqlDimensions.has(field))) {
    return `SQL-backed measure "${name}" or its inputs cannot be traversed through relationships.`;
  }
  return undefined;
}

/**
 * Every `<relationship>.<measure>` a dataset offers: one hop over each
 * queryable relationship whose target is in the contract, to each target
 * measure the rule accepts.
 */
export function selectableRelationshipMeasures(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDeploymentDatasetAnyVersion>,
): ReadonlySet<string> {
  const names = new Set<string>();
  for (const relationship of dataset.relationships) {
    if (!relationship.queryable) continue;
    const target = datasets.get(String(relationship.target));
    if (target === undefined) continue;
    for (const measure of target.measures as readonly MeasureShape[]) {
      if (relationshipMeasureRefusal(relationship, target, measure) === undefined) {
        names.add(`${String(relationship.name)}.${String(measure.name)}`);
      }
    }
  }
  return names;
}

/**
 * Resolves a qualified measure name against the contract, with the reason it
 * is refused. An unknown relationship or target measure reads as unknown.
 */
export function resolveRelationshipMeasure(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDeploymentDatasetAnyVersion>,
  qualified: string,
): RelationshipMeasureResolution {
  const parts = qualified.split('.');
  if (parts.length !== 2) return { ok: false, reason: `Unknown measure "${qualified}".` };
  const [relationshipName, measureName] = parts;
  const relationship = dataset.relationships.find(entry => String(entry.name) === relationshipName);
  const target = relationship === undefined ? undefined : datasets.get(String(relationship.target));
  const measure = (target?.measures as readonly MeasureShape[] | undefined)
    ?.find(entry => String(entry.name) === measureName);
  if (relationship === undefined || target === undefined || measure === undefined) {
    return { ok: false, reason: `Unknown measure "${qualified}".` };
  }
  const refusal = relationshipMeasureRefusal(relationship, target, measure)
    // Every to-one relationship is queryable in a valid contract; hasMany never is.
    ?? (relationship.queryable ? undefined : `Unknown measure "${qualified}".`);
  return refusal === undefined
    ? { ok: true, relationship: relationshipName, measure: measureName }
    : { ok: false, reason: refusal };
}
