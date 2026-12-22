import {
  relationshipMeasureRefusal as coreRelationshipMeasureRefusal,
  type ProtocolDatasetRelationship,
} from "@hypequery/protocol";
import type { AnyDataset, AnyMeasure } from "./accessors";

/**
 * Whether Published runs a measure through a relationship
 * (`customer.lifetimeValue`, RFC 0015) in a dataset query.
 *
 * `@hypequery/deployment` 0.16 (hypequery/hypequery#1069) accepts one-hop
 * relationship measures in the data plane the executor validates every
 * invocation with, by the same rule as below. Kept as a switch so the
 * catalogs and drift check can be built either way.
 */
export const JOINED_MEASURES_ON_PUBLISHED = true;

type Relationship = ProtocolDatasetRelationship;

/**
 * Why Core refuses a target measure through this relationship, or null when it
 * takes it. The rule is Core's own (`relationshipMeasureRefusal` in
 * `@hypequery/protocol`, which the data plane's `resolveRelationshipMeasure`
 * and `selectableRelationshipMeasures` apply), so the app offers exactly what
 * Published accepts:
 *
 * - The relationship is queryable and to one row: `hasMany` would fan out.
 * - The target measure is a base aggregate: not derived, window or shift.
 * - It doesn't merge aggregate states.
 * - Through `belongsTo`, its aggregation is duplicate-insensitive
 *   (`countDistinct`, `approxCountDistinct`, `min`, `max`, `argMax`,
 *   `argMin`); through `hasOne` any other is taken.
 * - It reads no field of the target's own relationships (a second hop).
 * - Neither it nor a dimension it reads (its field, its `argField`, its fixed
 *   filters') is SQL-backed.
 */
export function relationshipMeasureRefusal(
  relationship: Relationship,
  target: AnyDataset,
  measure: AnyMeasure,
): string | null {
  // Core lists measures only through queryable relationships (`datasetRelationshipMeasures`).
  if (relationship.queryable === false) return "the relationship isn't queryable";
  return coreRelationshipMeasureRefusal(relationship, target, measure) ?? null;
}

/** The target's measures Core takes through this relationship, in the target's order. */
export function joinableMeasures(relationship: Relationship, target: AnyDataset): AnyMeasure[] {
  return target.measures.filter(
    (measure) => relationshipMeasureRefusal(relationship, target, measure) === null,
  );
}

/**
 * Every `relationship.measure` name Core takes on this dataset, through
 * relationships into the datasets `allowed` keeps.
 */
export function relationshipMeasureNames(
  dataset: AnyDataset,
  datasets: ReadonlyMap<string, AnyDataset>,
  allowed: (target: string) => boolean = () => true,
): string[] {
  return dataset.relationships.flatMap((relationship) => {
    const target = datasets.get(String(relationship.target));
    if (!target || !allowed(String(target.name))) return [];
    return joinableMeasures(relationship, target).map(
      (measure) => `${String(relationship.name)}.${String(measure.name)}`,
    );
  });
}
