/**
 * RFC 0015 relationship measures as the data plane resolves them. The rule
 * itself lives in `@hypequery/protocol`, so this gateway, the agent catalog
 * and any other consumer accept exactly the same names.
 */

import { datasetRelationshipMeasures, relationshipMeasureRefusal } from '@hypequery/protocol';
import type { ProtocolDeploymentDatasetAnyVersion } from '@hypequery/protocol';

/** A selectable relationship measure, or why it is not one. */
export type RelationshipMeasureResolution =
  | { readonly ok: true; readonly relationship: string; readonly measure: string }
  | { readonly ok: false; readonly reason: string };

/** Every `<relationship>.<measure>` a dataset offers. */
export function selectableRelationshipMeasures(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDeploymentDatasetAnyVersion>,
): ReadonlySet<string> {
  return new Set(datasetRelationshipMeasures(dataset, datasets).map(entry => entry.name));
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
  const measure = (target?.measures as readonly { readonly name: unknown }[] | undefined)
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
