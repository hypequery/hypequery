/**
 * Relationship-qualified fields read by measures' fixed filters.
 *
 * A base measure may narrow its own rows on a to-one relationship's field, e.g.
 * `count(comment_id)` filtered on `response.is_test = false`. That filter names
 * a relationship the query itself never mentions, so join planning, tenant
 * checks and validation must look inside the measures a query computes, not
 * only at its dimensions, filters and ordering.
 */

import { filterLeaves } from './filter-tree.js';
import { baseMeasureNames, getBaseMeasure } from './dataset-measures.js';
import { measureDependencyNames } from './measure-dependencies.js';
import { isQualifiedField, resolveQualifiedField } from './relationship-fields.js';
import { resolveMeasureFilterField } from './measure-filter-field.js';
import type {
  AnyDatasetInstance,
  DatasetQuery,
  MeasureFilterNode,
} from '../types.js';

/** The relationship-qualified fields one filter tree reads, in order, deduplicated. */
export function qualifiedMeasureFilterFields(
  ds: AnyDatasetInstance,
  filters: readonly MeasureFilterNode[] | undefined,
): string[] {
  const fields = filterLeaves(filters)
    .map(filter => filter.field)
    .filter((field): field is string => typeof field === 'string')
    .map(field => resolveMeasureFilterField(ds, field).field)
    .filter(isQualifiedField);
  return [...new Set(fields)];
}

/**
 * The base measures a selection computes, with every derived, window and shift
 * input expanded. Relationship measures (`<relationship>.<measure>`) are not
 * local, so they contribute nothing here.
 */
function computedBaseMeasures(ds: AnyDatasetInstance, selected: readonly string[]) {
  return measureDependencyNames(ds.measures, selected).flatMap((name) => {
    const definition = getBaseMeasure(ds.measures, name);
    return definition ? [{ name, definition }] : [];
  });
}

/** Relationship-qualified fields read by the fixed filters of the selected measures. */
export function selectedMeasureFilterFields(ds: AnyDatasetInstance, selected: readonly string[]): string[] {
  return [...new Set(computedBaseMeasures(ds, selected)
    .flatMap(({ definition }) => qualifiedMeasureFilterFields(ds, definition.filters)))];
}

/**
 * Relationship-qualified fields read by a dataset query's measures: the
 * selected ones, or every base measure when `measures` is omitted, exactly as
 * the planners select them.
 */
export function datasetQueryMeasureFilterFields(
  ds: AnyDatasetInstance,
  query: Pick<DatasetQuery, 'measures'>,
): string[] {
  return selectedMeasureFilterFields(ds, query.measures ?? baseMeasureNames(ds.measures));
}

function filterFieldErrors(ds: AnyDatasetInstance, owner: string, fields: readonly string[]): string[] {
  return fields.flatMap((field) => {
    const resolution = resolveQualifiedField(ds, field);
    return resolution?.error ? [`${owner} filter on "${field}": ${resolution.error}`] : [];
  });
}

/**
 * Why a selection's relationship measure filters cannot be planned: each must
 * name one hop over a to-one relationship (`belongsTo` / `hasOne`) and a
 * column-backed dimension of its target, the same rule a query's own
 * relationship fields follow.
 */
export function selectedMeasureFilterErrors(ds: AnyDatasetInstance, selected: readonly string[]): string[] {
  return computedBaseMeasures(ds, selected).flatMap(({ name, definition }) => (
    filterFieldErrors(ds, `Measure "${name}"`, qualifiedMeasureFilterFields(ds, definition.filters))
  ));
}
