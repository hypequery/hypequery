/**
 * The RFC 0015 relationship-measure rule, decided from a contract alone.
 *
 * A query may select `<relationship>.<measure>` when one hop over a queryable,
 * to-one relationship reaches a base aggregate the join cannot inflate. Data
 * planes use this to accept exactly what an executor can plan; catalogs use it
 * to list what an agent may select.
 */

import type { ProtocolExpression } from '../expressions/index.js';
import { datasetAllowedFilters, type ProtocolAnyVersionDataset } from './readers.js';
import type { ProtocolDatasetRelationship } from './types.js';

/** Aggregations a repeated target row cannot change (RFC 0015, "Duplicate sensitivity"). */
const DUPLICATE_INSENSITIVE: ReadonlySet<string> = new Set([
  'countDistinct', 'approxCountDistinct', 'min', 'max', 'argMax', 'argMin',
]);

/** A selectable `<relationship>.<measure>`, with the target measure it reads. */
export interface ProtocolRelationshipMeasure<TMeasure = ProtocolAnyVersionDataset['measures'][number]> {
  /** The qualified name a query selects. */
  readonly name: string;
  readonly relationship: ProtocolDatasetRelationship;
  readonly measure: TMeasure;
}

interface MeasureShape {
  readonly name: unknown;
  readonly kind?: unknown;
  readonly aggregation?: unknown;
  readonly field?: unknown;
  readonly argField?: unknown;
  readonly sql?: unknown;
  readonly filters?: readonly ProtocolExpression[];
}

/** Every field a measure filter compares, through `and`/`or`/`not` groups. */
function filterFields(expression: ProtocolExpression): string[] {
  if (expression.kind === 'logical') {
    return expression.operator === 'not'
      ? filterFields(expression.operand)
      : expression.operands.flatMap(filterFields);
  }
  return expression.kind === 'comparison' && expression.left.kind === 'reference' ? [String(expression.left.name)] : [];
}

/**
 * Why `measure`, declared on `target`, cannot be selected through
 * `relationship`, or undefined when it can. Queryability is not checked here:
 * every to-one relationship of a valid contract is queryable.
 */
export function relationshipMeasureRefusal(
  relationship: ProtocolDatasetRelationship,
  target: ProtocolAnyVersionDataset,
  measure: object,
): string | undefined {
  const shape = measure as MeasureShape;
  const name = `${String(relationship.name)}.${String(shape.name)}`;
  if (relationship.kind === 'hasMany') return `Measure "${name}" cannot traverse hasMany: it would fan out aggregates.`;
  if (shape.kind !== undefined || typeof shape.aggregation !== 'string') {
    return `Measure "${name}" must reference a base aggregate; derived, window, and shift measures are not selectable through relationships.`;
  }
  if (shape.aggregation === 'merge') {
    return `Measure "${name}" cannot merge aggregate states through a relationship. Query the target dataset directly.`;
  }
  if (relationship.kind === 'belongsTo' && !DUPLICATE_INSENSITIVE.has(shape.aggregation)) {
    return `Measure "${name}" cannot use ${shape.aggregation} through belongsTo: repeated target rows would inflate it. Use a duplicate-insensitive measure or query the target dataset.`;
  }
  // A measure filter may name a declared filter, which reads its field.
  const named = new Map(datasetAllowedFilters(target).map(filter => [String(filter.name), String(filter.field)]));
  const referenced = [
    ...[shape.field, shape.argField].filter(field => field !== undefined && field !== null).map(String),
    ...(shape.filters ?? []).flatMap(filterFields).map(field => named.get(field) ?? field),
  ];
  // The target's own relationship field would be a second hop.
  if (referenced.some(field => field.includes('.'))) {
    return `Measure "${name}" reads the target's own relationship, which would be a second hop. Query the target dataset directly.`;
  }
  const sqlDimensions = new Set(target.dimensions
    .filter(dimension => dimension.source.kind !== 'column')
    .map(dimension => String(dimension.name)));
  if (shape.sql !== undefined || referenced.some(field => sqlDimensions.has(field))) {
    return `SQL-backed measure "${name}" or its inputs cannot be traversed through relationships.`;
  }
  return undefined;
}

/**
 * Every `<relationship>.<measure>` a dataset offers, in relationship then
 * measure order: one hop over each queryable relationship whose target is in
 * `datasets`, to each target measure the rule accepts.
 */
export function datasetRelationshipMeasures<TDataset extends ProtocolAnyVersionDataset>(
  dataset: ProtocolAnyVersionDataset,
  datasets: ReadonlyMap<string, TDataset>,
): readonly ProtocolRelationshipMeasure<TDataset['measures'][number]>[] {
  return dataset.relationships.flatMap(relationship => {
    if (!relationship.queryable) return [];
    const target = datasets.get(String(relationship.target));
    if (target === undefined) return [];
    return (target.measures as readonly TDataset['measures'][number][])
      .filter(measure => relationshipMeasureRefusal(relationship, target, measure) === undefined)
      .map(measure => ({
        name: `${String(relationship.name)}.${String((measure as MeasureShape).name)}`,
        relationship,
        measure,
      }));
  });
}
