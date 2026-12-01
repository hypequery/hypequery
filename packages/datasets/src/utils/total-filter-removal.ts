/**
 * RFC 0034 `removeFilters`: which of the caller's filters a total ignores.
 *
 * A total with `removeFilters: true` ignores the caller's filters on the
 * dimensions it drops: every dimension but `keep`, or `exclude`. Only the
 * caller's `filters` are removed. Tenant scope, row policies, enforced
 * constraints and segments are applied elsewhere and always stay.
 */

import type { AnyDatasetInstance, DatasetFilterNode, DatasetQuery, TotalMeasureDefinition } from '../types.js';
import { filterLeaves, isFilterGroup } from './filter-tree.js';
import { datasetTimeKeys } from './dataset-time-keys.js';
import { isTotalMeasure } from './dataset-measures.js';
import { measureDependencyNames } from './measure-dependencies.js';

/** The dimension a filter field reads: a declared filter's field, or the name itself. */
function filteredDimension(ds: AnyDatasetInstance, field: string): string {
  return Object.hasOwn(ds.filters ?? {}, field) ? ds.filters[field]!.field ?? field : field;
}

/** True when the total drops `dimension`, so a caller filter on it doesn't narrow the total. */
export function totalDropsDimension(ds: AnyDatasetInstance, total: TotalMeasureDefinition, dimension: string): boolean {
  // The time axis is always kept, like the query's period.
  const timeColumns = new Set(datasetTimeKeys(ds).map(key => ds.dimensions[key]?.column ?? key));
  if (timeColumns.has(ds.dimensions[dimension]?.column ?? dimension)) return false;
  if (total.keep !== undefined) return !total.keep.includes(dimension);
  return (total.exclude ?? []).includes(dimension);
}

/**
 * The caller's filters without the ones the total ignores. A top-level filter
 * or group is removed only when every comparison in it reads a dropped
 * dimension; a group that mixes dropped and kept fields stays whole, because
 * removing part of an `or` would widen it.
 */
export function filtersForTotal(
  ds: AnyDatasetInstance,
  total: TotalMeasureDefinition,
  filters: readonly DatasetFilterNode[],
): DatasetFilterNode[] {
  if (total.removeFilters !== true) return [...filters];
  return filters.filter(node => {
    const leaves = isFilterGroup(node) ? filterLeaves([node]) : [node];
    return leaves.length === 0
      || !leaves.every(leaf => totalDropsDimension(ds, total, filteredDimension(ds, leaf.field)));
  });
}

/** True when the query reads, at any depth, a total measure with `removeFilters`. */
export function selectsFilterRemovingTotal(ds: AnyDatasetInstance, query: DatasetQuery): boolean {
  const local = (query.measures ?? []).filter(name => !name.includes('.') && Object.hasOwn(ds.measures, name));
  return measureDependencyNames(ds.measures, local).some(name => {
    const definition = ds.measures[name];
    return isTotalMeasure(definition) && definition.removeFilters === true;
  });
}
