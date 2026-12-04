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
import { measureDependencies, measureDependencyNames } from './measure-dependencies.js';

/**
 * The dimension a filter reads. A declared filter names its field, which may
 * be a dimension or the physical column a dimension reads (`region_code`
 * behind `region`); both resolve to the dimension's name.
 */
function filteredDimension(ds: AnyDatasetInstance, field: string): string {
  const target = Object.hasOwn(ds.filters ?? {}, field) ? ds.filters[field]!.field ?? field : field;
  if (Object.hasOwn(ds.dimensions, target)) return target;
  const byColumn = Object.entries(ds.dimensions).find(([, dimension]) => dimension.column === target);
  return byColumn?.[0] ?? target;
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

/**
 * The caller-filter scopes a statement needs. Each `removeFilters` total reads
 * its input under the filters of the stage that reads it, minus the ones it
 * ignores, so a total read by another total never restores a filter the
 * outer one removed. `next` gives the scope a total switches to from its
 * reader's scope.
 */
export function totalFilterScopes(
  ds: AnyDatasetInstance,
  roots: readonly string[],
  filters: readonly DatasetFilterNode[],
): {
  readonly root: string;
  readonly scopes: ReadonlyMap<string, readonly DatasetFilterNode[]>;
  next(scope: string, total: string): string;
} {
  // A scope is always a subset of the caller's filters, so it is keyed by the
  // positions it keeps. Filter values are never serialized: they may hold
  // values (bigint) that JSON can't represent.
  const keyOf = (nodes: readonly DatasetFilterNode[]) => nodes.map(node => filters.indexOf(node)).join(',');
  const root = keyOf(filters);
  const scopes = new Map<string, readonly DatasetFilterNode[]>([[root, [...filters]]]);
  const transitions = new Map<string, string>();
  const seen = new Set<string>();
  const visit = (name: string, current: readonly DatasetFilterNode[]) => {
    const scope = keyOf(current);
    const tag = `${name}|${scope}`;
    if (seen.has(tag) || !Object.hasOwn(ds.measures, name)) return;
    seen.add(tag);
    const definition = ds.measures[name];
    let next = current;
    if (isTotalMeasure(definition) && definition.removeFilters === true) {
      next = filtersForTotal(ds, definition, current);
      const key = keyOf(next);
      if (!scopes.has(key)) scopes.set(key, next);
      transitions.set(`${scope}|${name}`, key);
    }
    for (const input of measureDependencies(definition)) visit(input, next);
  };
  for (const name of roots) if (!name.includes('.')) visit(name, filters);
  return { root, scopes, next: (scope, total) => transitions.get(`${scope}|${total}`) ?? scope };
}
