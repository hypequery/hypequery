import type { ProtocolDeploymentDataset, ProtocolDeploymentDatasetAnyVersion } from '../deployments/index.js';
import { datasetAllowedFilters, datasetSegments } from '../deployments/readers.js';
import { expressionReferences } from '../deployments/segments.js';
import type {
  ProtocolFieldVisibility,
  ProtocolVisibleDatasetFields,
  ProtocolVisibleFields,
} from './types.js';

function pick(all: readonly string[], allowed: ProtocolVisibleFields): Set<string> {
  if (allowed === '*') return new Set(all);
  const permitted = new Set(allowed);
  return new Set(all.filter(name => permitted.has(name)));
}

/** The measures a measure is computed from: a derived measure's inputs, or the one a time measure wraps. */
function measureInputs(measure: object): readonly string[] {
  if ('uses' in measure && Array.isArray(measure.uses)) {
    return measure.uses.map((use: { measure: unknown }) => String(use.measure));
  }
  if ('measure' in measure && typeof measure.measure === 'string') return [measure.measure];
  return [];
}

/**
 * Whether a relationship's local join keys are visible. A joined `to` field
 * holds the same values as its `from` key, so exposing the join while hiding
 * the key would let a caller read the key back through the relationship.
 * Execution joins on keys as physical columns, so a key counts as visible only
 * when a visible dimension reads that column. A dimension merely named like
 * the key doesn't count: it may read a different column.
 */
function joinKeysVisible(
  relationship: ProtocolDeploymentDataset['relationships'][number],
  dataset: ProtocolDeploymentDatasetAnyVersion,
  visible: ReadonlySet<string>,
  allDimensions: boolean,
): boolean {
  if (allDimensions) return true;
  const keys = [String(relationship.from), ...(relationship.keys ?? []).map(key => String(key.from))];
  return keys.every(key => dataset.dimensions.some(dimension => (
    visible.has(String(dimension.name))
    && dimension.source.kind === 'column'
    && dimension.source.column === key
  )));
}

/** A measure over the dataset's time axis (window or shift), which needs the time field. */
function isTimeMeasure(measure: object): boolean {
  const kind = (measure as { kind?: unknown }).kind;
  return kind === 'window' || kind === 'shift';
}

/**
 * The dimensions an RFC 0034 nested or total measure groups by, and whether it
 * buckets the time field. A stage grouped by a hidden dimension would reveal
 * per-value results of it, so the measure is visible only when they are.
 */
function multiStageGrouping(measure: object): { dimensions: readonly string[]; time: boolean } | undefined {
  const value = measure as { kind?: unknown; grain?: unknown; keep?: unknown; exclude?: unknown; timeGrain?: unknown };
  if (value.kind !== 'nested' && value.kind !== 'total') return undefined;
  const names = [value.grain, value.keep, value.exclude]
    .flatMap(list => (Array.isArray(list) ? list.map(String) : []));
  return { dimensions: names, time: value.timeGrain !== undefined };
}

/**
 * What one dataset exposes under a visibility policy, or null when the policy
 * hides the dataset (RFC 0019).
 *
 * Names the policy lists but the contract doesn't have are ignored, so a
 * policy written against one release keeps working after a later release
 * removes a field. Visibility only narrows: a dimension the contract marks
 * non-groupable or non-filterable stays so.
 *
 * - A one-hop `relationship.dimension` is visible only when the target dataset
 *   and that dimension are visible in the target's own entry, and the
 *   relationship's local join keys are visible.
 * - A declared filter is visible only when the dimension it filters is.
 * - The time field is visible only as a visible dimension; grouping by period
 *   and time measures need it.
 * - A measure is visible only when it is listed and every measure it is
 *   computed from is visible too. A derived ratio over a hidden measure would
 *   let a caller recover the hidden value.
 * - Measures are authorized by name, independently of the dimensions they
 *   aggregate: `revenue = sum(amount)` stays visible with `amount` hidden. A
 *   `min`, `max`, `argMax` or `countDistinct` over a hidden dimension reveals
 *   its values, so list measures explicitly rather than use `*` when a dataset
 *   has any that must stay hidden; `*` also exposes measures added later.
 * - A contract 3 segment is visible only when every dimension its predicate
 *   reads is a visible local dimension.
 * - A nested or total measure (RFC 0034) is visible only when every dimension
 *   it names (`grain`, `keep`, `exclude`) is a visible local dimension, and
 *   the time field is visible when it has a `timeGrain`.
 * - A one-hop `relationship.measure` is visible only when the relationship is
 *   (its target and local join keys are visible) and the target's own entry
 *   lists that base measure.
 */
export function resolveProtocolVisibleDatasetFields(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDeploymentDatasetAnyVersion>,
  visibility: ProtocolFieldVisibility,
): ProtocolVisibleDatasetFields | null {
  const entry = Object.hasOwn(visibility.datasets, String(dataset.name))
    ? visibility.datasets[String(dataset.name)]
    : undefined;
  if (entry === undefined) return null;

  const local = pick(dataset.dimensions.map(dimension => String(dimension.name)), entry.dimensions);
  const dimensions = new Set(local);
  const timeField = dataset.timeField !== undefined && local.has(String(dataset.timeField));
  const relationships = new Set<string>();
  const relationshipMeasures = new Set<string>();
  for (const relationship of dataset.relationships) {
    const target = datasets.get(String(relationship.target));
    const targetEntry = target && Object.hasOwn(visibility.datasets, String(target.name))
      ? visibility.datasets[String(target.name)]
      : undefined;
    if (!target || targetEntry === undefined) continue;
    if (!joinKeysVisible(relationship, dataset, local, entry.dimensions === '*')) continue;
    relationships.add(String(relationship.name));
    const visible = pick(target.dimensions.map(dimension => String(dimension.name)), targetEntry.dimensions);
    for (const name of visible) dimensions.add(`${String(relationship.name)}.${name}`);
    // Only base measures can be selected through a join, and a base measure
    // is computed from no other measure, so being listed is enough.
    const targetBase = (target.measures as readonly object[])
      .filter(measure => !('uses' in measure) && !isTimeMeasure(measure) && multiStageGrouping(measure) === undefined)
      .map(measure => String((measure as { name: unknown }).name));
    for (const name of pick(targetBase, targetEntry.measures)) {
      relationshipMeasures.add(`${String(relationship.name)}.${name}`);
    }
  }

  const allowList = datasetAllowedFilters(dataset);
  const filters = new Set(
    allowList
      .filter(filter => dimensions.has(String(filter.field)))
      .map(filter => String(filter.name)),
  );

  const byName = new Map<string, object>(dataset.measures.map(measure => [String(measure.name), measure]));
  const listed = pick([...byName.keys()], entry.measures);
  const decided = new Map<string, boolean>();
  const isVisible = (name: string, path: ReadonlySet<string>): boolean => {
    const known = decided.get(name);
    if (known !== undefined) return known;
    const measure = byName.get(name);
    const grouping = measure === undefined ? undefined : multiStageGrouping(measure);
    // A cycle can't occur in a valid contract; refuse rather than recurse.
    const visible = measure !== undefined
      && listed.has(name)
      && !path.has(name)
      && (!isTimeMeasure(measure) || timeField)
      && (grouping === undefined || (grouping.dimensions.every(dimension => local.has(dimension)) && (!grouping.time || timeField)))
      && measureInputs(measure).every(input => isVisible(input, new Set([...path, name])));
    decided.set(name, visible);
    return visible;
  };
  const measures = new Set([...byName.keys()].filter(name => isVisible(name, new Set())));

  const segments = new Set(datasetSegments(dataset)
    .filter(segment => expressionReferences(segment.predicate).every(name => local.has(String(name))))
    .map(segment => String(segment.name)));

  return Object.freeze({ dimensions, measures, relationshipMeasures, filters, relationships, timeField, segments });
}
