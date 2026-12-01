import type { DatasetEvents, DatasetSqlSource, RowResolution } from './types.js';
import type { ProtocolExpression } from '@hypequery/protocol';
import { derivedMeasureCatalogExpression } from './utils/protocol-metric-expressions.js';
import type { RelationshipKey } from './types.js';
import { listRelationshipMeasures } from './utils/relationship-measures.js';
import { inheritedBaseMeasure } from './utils/measure-dependencies.js';
import { windowCatalogMetadata, type WindowCatalogMetadata } from './utils/window-catalog-metadata.js';
import { splitDatasetMeasures } from './utils/dataset-measures.js';
import type {
  AnyDatasetInstance,
  DimensionDefinition,
  MeasureDefinition,
  MetricHandle,
  RelationshipDefinition,
  SemanticFilterDefinition,
  DatasetLimits,
  DatasetDefaults,
  DatasetFreshness,
  SemanticMetadata,
  TimeGrain,
} from './types.js';
import { SEMANTIC_FILTER_OPERATORS } from './constants.js';
import { datasetTimeGrains } from './utils/dataset-time-grains.js';
import type { AggregateStateFunction } from './utils/aggregate-state-functions.js';
import { isApproximateBaseMeasure, isApproximateDerivedMeasure, isApproximateMeasure } from './utils/approximate-measures.js';
import { usesTimeMeasure } from './utils/time-query-measures.js';
import { measureSupportedGrains } from './utils/measure-time-grains.js';
import {
  listGroupableRelationshipFields,
  listQueryableRelationshipFields,
} from './utils/relationship-fields.js';
import { snapshotSemanticMetadata } from './utils/semantic-metadata.js';

export interface DimensionCatalogEntry extends SemanticMetadata {
  type: DimensionDefinition['fieldType'];
  column?: string;
  sql?: string;
  label?: string;
  description?: string;
  filterable: boolean;
  groupable: boolean;
}

export interface MeasureCatalogEntry extends SemanticMetadata, WindowCatalogMetadata {
  aggregation?: MeasureDefinition['aggregation'];
  field?: string;
  /** Second column for argMax/argMin. */
  argField?: string;
  /** Percentile level in [0, 1]. */
  level?: number;
  /** State function a `merge` measure finalizes (`uniq` for `uniqMerge`). */
  stateFunction?: AggregateStateFunction;
  sql?: string;
  label?: string;
  description?: string;
  filterCount?: number;
  /** Present, as `true`, when the measure returns an estimate. */
  approximate?: true;
}

export interface DerivedMeasureCatalogEntry extends SemanticMetadata, WindowCatalogMetadata {
  uses?: { alias: string; measure: string }[];
  expression?: ProtocolExpression;
  label?: string;
  description?: string;
  /** Present, as `true`, when any measure the formula uses is approximate. */
  approximate?: true;
}

/** A named segment. Its filters stay in the definition and are never catalogued. */
export interface SegmentCatalogEntry {
  label?: string;
  description?: string;
}

export interface FilterCatalogEntry extends SemanticMetadata {
  field: string;
  label?: string;
  description?: string;
  operators: SemanticFilterDefinition['operators'];
  valueType?: DimensionDefinition['fieldType'];
}

export interface MetricCatalogEntry extends SemanticMetadata {
  kind: ReturnType<MetricHandle['contract']>['kind'];
  dataset: string;
  valueType: 'number';
  label?: string;
  description?: string;
  dimensions: string[];
  measures?: string[];
  filters: string[];
  grains: string[];
  grain?: string;
  requires?: string[];
}

export interface RelationshipCatalogEntry {
  kind: RelationshipDefinition['kind'];
  target: string;
  from: string;
  to: string;
  keys?: readonly RelationshipKey[];
  queryable: boolean;
  fields: string[];
  /**
   * Subset of `fields` usable as a grouping key. Optional so an externally
   * supplied catalog that predates it still resolves, falling back to `fields`.
   */
  groupableFields?: string[];
  /** Safe selectable base aggregates, keyed by qualified name. */
  measures?: Record<string, MeasureCatalogEntry>;
}

export interface DatasetCatalog extends SemanticMetadata {
  name: string;
  description?: string;
  source: string;
  /** RFC 0028: the SQL source, when `source` aliases a derived table. */
  sqlSource?: DatasetSqlSource;
  rowResolution?: RowResolution;
  freshness?: DatasetFreshness;
  owner?: string;
  defaults?: DatasetDefaults;
  tenantKey?: string;
  timeKey?: string;
  /** Present when rows are events: funnel and retention can run (RFC 0027). */
  events?: DatasetEvents;
  /** Alternate time axes a query may select; absent when the dataset declares none. */
  timeKeys?: string[];
  dimensions: Record<string, DimensionCatalogEntry>;
  measures: Record<string, MeasureCatalogEntry>;
  /** Dataset-owned post-aggregation measures; absent in older hosted catalogs. */
  derivedMeasures?: Record<string, DerivedMeasureCatalogEntry>;
  metrics: Record<string, MetricCatalogEntry>;
  filters: Record<string, FilterCatalogEntry>;
  /** Named segments; absent when the dataset declares none. */
  segments?: Record<string, SegmentCatalogEntry>;
  relationships: Record<string, RelationshipCatalogEntry>;
  limits?: DatasetLimits;
  requiresTenant: boolean;
  supportedGrains: TimeGrain[];
  orderableFields: string[];
  maxLimit?: number;
}

export type DatasetCatalogMap = Record<string, DatasetCatalog>;
export type DatasetCatalogSource = AnyDatasetInstance & {
  metrics?: Record<string, MetricHandle>;
};

function dimensionToCatalog(dimension: DimensionDefinition): DimensionCatalogEntry {
  return {
    type: dimension.fieldType,
    column: dimension.column,
    sql: dimension.sql,
    label: dimension.label,
    description: dimension.description,
    ...snapshotSemanticMetadata(dimension),
    filterable: dimension.filterable !== false,
    groupable: dimension.groupable !== false,
  };
}

function measureToCatalog(measure: MeasureDefinition): MeasureCatalogEntry {
  return {
    aggregation: measure.aggregation,
    field: measure.field,
    argField: measure.argField,
    level: measure.level,
    ...(measure.stateFunction !== undefined ? { stateFunction: measure.stateFunction } : {}),
    sql: measure.sql,
    label: measure.label,
    description: measure.description,
    ...snapshotSemanticMetadata(measure),
    filterCount: measure.filters?.length ?? 0,
    ...(isApproximateBaseMeasure(measure) ? { approximate: true as const } : {}),
  };
}

function filterToCatalog(
  filter: SemanticFilterDefinition,
  dimensions: AnyDatasetInstance['dimensions'],
): FilterCatalogEntry {
  return {
    field: filter.field,
    label: filter.label,
    description: filter.description,
    ...snapshotSemanticMetadata(filter),
    operators: filter.operators ? [...filter.operators] : [...SEMANTIC_FILTER_OPERATORS],
    valueType: dimensions[filter.field]?.fieldType,
  };
}

function metricToCatalog(metric: MetricHandle): MetricCatalogEntry {
  const contract = metric.contract();
  return {
    kind: contract.kind,
    dataset: contract.dataset,
    valueType: contract.valueType,
    label: contract.label,
    description: contract.description,
    ...snapshotSemanticMetadata(contract),
    dimensions: contract.dimensions,
    measures: contract.measures,
    filters: contract.filters,
    grains: contract.grains,
    grain: contract.grain,
    requires: contract.requires,
  };
}

function relationshipToCatalog(
  name: string,
  relationship: RelationshipDefinition,
): RelationshipCatalogEntry {
  const measures = Object.fromEntries(Object.entries(listRelationshipMeasures(name, relationship))
    .map(([key, definition]) => [key, measureToCatalog(definition)]));
  return {
    kind: relationship.kind,
    target: relationship.target().name,
    from: relationship.from,
    to: relationship.to,
    ...(relationship.keys ? { keys: relationship.keys.map(key => ({ ...key })) } : {}),
    queryable: relationship.kind !== 'hasMany',
    fields: listQueryableRelationshipFields(name, relationship),
    groupableFields: listGroupableRelationshipFields(name, relationship),
    ...(Object.keys(measures).length ? { measures } : {}),
  };
}

/** All queryable relationship field names (`<relationship>.<dimension>`) a catalog advertises. */
export function getQueryableRelationshipFields(catalog: DatasetCatalog): string[] {
  return Object.values(catalog.relationships)
    .filter(relationship => relationship.queryable)
    .flatMap(relationship => relationship.fields);
}

/** Safe relationship aggregates advertised by a catalog. */
export function getQueryableRelationshipMeasures(catalog: DatasetCatalog): string[] {
  return Object.values(catalog.relationships).filter(relationship => relationship.queryable)
    .flatMap(relationship => Object.keys(relationship.measures ?? {}));
}

/** The queryable relationship fields a catalog also allows as grouping keys. */
export function getGroupableRelationshipFields(catalog: DatasetCatalog): string[] {
  return Object.values(catalog.relationships)
    .filter(relationship => relationship.queryable)
    .flatMap(relationship => relationship.groupableFields ?? relationship.fields);
}

export function getDatasetCatalog(dataset: DatasetCatalogSource): DatasetCatalog {
  const dimensionNames = Object.keys(dataset.dimensions);
  const { base: baseMeasures, derived, windows, shifts, multiStage } = splitDatasetMeasures(dataset.measures);
  const measureNames = [...Object.keys(baseMeasures), ...Object.keys(windows), ...Object.keys(shifts), ...Object.keys(multiStage)];
  const derivedMeasures = Object.entries(derived);
  const derivedMeasureNames = derivedMeasures.map(([name]) => name);
  const metricNames = Object.keys(dataset.metrics ?? {});
  const supportedGrains = [...datasetTimeGrains(dataset)];
  const maxLimit = dataset.limits?.maxResultSize;
  const relationships = Object.fromEntries(
    Object.entries(dataset.relationships).map(([name, relationship]) => [
      name,
      relationshipToCatalog(name, relationship),
    ]),
  );

  return {
    name: dataset.name,
    description: dataset.description,
    ...snapshotSemanticMetadata(dataset),
    source: dataset.source,
    ...(dataset.sqlSource === undefined ? {} : {
      sqlSource: {
        sql: dataset.sqlSource.sql,
        alias: dataset.sqlSource.alias,
        dependencies: [...dataset.sqlSource.dependencies],
        columns: { ...dataset.sqlSource.columns },
      },
    }),
    ...(dataset.rowResolution === undefined ? {} : { rowResolution: { ...dataset.rowResolution } }),
    freshness: dataset.freshness,
    owner: dataset.owner,
    defaults: dataset.defaults,
    tenantKey: dataset.tenantKey,
    timeKey: dataset.timeKey,
    ...(dataset.events === undefined ? {} : { events: { ...dataset.events } }),
    ...(dataset.timeKeys?.length ? { timeKeys: [...dataset.timeKeys] } : {}),
    dimensions: Object.fromEntries(
      Object.entries(dataset.dimensions).map(([name, dimension]) => [
        name,
        dimensionToCatalog(dimension),
      ]),
    ),
    measures: Object.fromEntries(
      [
        ...Object.entries(baseMeasures).map(([name, measure]) => [name, measureToCatalog(measure)]),
        ...[...Object.entries(windows), ...Object.entries(shifts)].map(([name, window]) => [name, {
          ...(inheritedBaseMeasure(dataset.measures, window.measure)
            ? measureToCatalog(inheritedBaseMeasure(dataset.measures, window.measure)!) : {}),
          ...(isApproximateMeasure(dataset.measures, name) ? { approximate: true as const } : {}),
          ...snapshotSemanticMetadata(window),
          label: window.label,
          description: window.description,
          ...windowCatalogMetadata(window),
          supportedGrains: measureSupportedGrains(dataset.measures, name, supportedGrains),
        }]),
        // RFC 0034: listed with their kind and grouping, never an aggregation.
        ...Object.entries(multiStage).map(([name, definition]) => [name, {
          ...(isApproximateMeasure(dataset.measures, name) ? { approximate: true as const } : {}),
          ...snapshotSemanticMetadata(definition),
          label: definition.label,
          description: definition.description,
          ...windowCatalogMetadata(definition),
        }]),
      ],
    ),
    ...(derivedMeasures.length > 0 ? {
      derivedMeasures: Object.fromEntries(
        derivedMeasures.map(([name, definition]) => [
          name,
          {
            ...snapshotSemanticMetadata(definition),
            uses: Object.entries(definition.uses).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([alias, measure]) => ({ alias, measure })),
            expression: derivedMeasureCatalogExpression(definition),
            ...(usesTimeMeasure(definition, dataset.measures) ? {
              requiresTimeRange: true as const,
              supportedGrains: measureSupportedGrains(dataset.measures, name, supportedGrains),
            } : {}),
            label: definition.label,
            description: definition.description,
            ...(isApproximateDerivedMeasure(dataset.measures, definition) ? { approximate: true as const } : {}),
          },
        ]),
      ),
    } : {}),
    metrics: Object.fromEntries(
      Object.entries(dataset.metrics ?? {}).map(([name, metric]) => [
        name,
        metricToCatalog(metric),
      ]),
    ),
    ...(Object.keys(dataset.segments ?? {}).length > 0 ? {
      segments: Object.fromEntries(
        Object.entries(dataset.segments).map(([name, segment]) => [name, {
          ...(segment.label !== undefined ? { label: segment.label } : {}),
          ...(segment.description !== undefined ? { description: segment.description } : {}),
        }]),
      ),
    } : {}),
    filters: Object.fromEntries(
      Object.entries(dataset.filters).map(([name, filter]) => [
        name,
        filterToCatalog(filter, dataset.dimensions),
      ]),
    ),
    relationships,
    limits: dataset.limits,
    requiresTenant: !!dataset.tenantKey,
    supportedGrains,
    orderableFields: [
      ...dimensionNames,
      ...measureNames,
      ...derivedMeasureNames,
      ...metricNames,
      ...Object.values(relationships).flatMap(relationship => [...relationship.fields, ...Object.keys(relationship.measures ?? {})]),
      ...(dataset.timeKey ? ['period'] : []),
    ],
    maxLimit,
  };
}

export function getDatasetCatalogs(datasets: Record<string, DatasetCatalogSource>): DatasetCatalogMap {
  return Object.fromEntries(
    Object.entries(datasets).map(([name, dataset]) => [
      name,
      getDatasetCatalog(dataset),
    ]),
  );
}
