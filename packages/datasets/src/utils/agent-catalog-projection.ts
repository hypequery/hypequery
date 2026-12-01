import { windowCatalogMetadata, type WindowCatalogMetadata } from './window-catalog-metadata.js';
/**
 * Per-source projections behind `projectAgentSafeCatalog()`.
 *
 * Each function maps one dataset representation onto the logical shape an agent
 * may see. They all apply the same rules — drop dimensions that are neither
 * filterable nor groupable, keep only filters whose field survived that drop,
 * keep only metric references that resolve, snapshot semantic metadata, and
 * sort every collection by name — so the projection is deterministic regardless
 * of which source produced it.
 */

import { datasetAllowedFilters, datasetRelationshipMeasures, datasetSegments } from '@hypequery/protocol';
import type {
  ProtocolDatasetContract,
  ProtocolDatasetFilter,
  ProtocolDeploymentDatasetAnyVersion,
} from '@hypequery/protocol';
import type {
  AgentCatalogDataset,
  AgentCatalogDimension,
  AgentCatalogFilter,
} from '../agent-catalog.js';
import type {
  DatasetDefaults,
  DatasetFreshness,
  DatasetLimits,
  FieldType,
  SemanticMetadata,
} from '../types.js';
import { compareStrings, uniqueSorted } from './canonical-json.js';
import { snapshotSemanticMetadata } from './semantic-metadata.js';

/**
 * The structural shape shared by `DatasetCatalog` and `ContractDataset`.
 *
 * Both carry their collections as name-keyed records with the same entry
 * fields, so one projection covers the local-catalog and semantic-contract
 * sources. Only what the projection reads is declared here.
 */
export interface RecordShapedDataset extends SemanticMetadata {
  readonly name: string;
  readonly description?: string;
  readonly freshness?: DatasetFreshness;
  readonly owner?: string;
  readonly defaults?: DatasetDefaults;
  readonly timeKey?: string;
  readonly dimensions: Readonly<Record<string, SemanticMetadata & {
    readonly type: FieldType;
    /** The column a dimension reads, when it differs from its name. */
    readonly column?: string;
    readonly label?: string;
    readonly description?: string;
    readonly filterable: boolean;
    readonly groupable: boolean;
  }>>;
  readonly measures: Readonly<Record<string, SemanticMetadata & WindowCatalogMetadata & {
    readonly label?: string;
    readonly description?: string;
    readonly approximate?: true;
  }>>;
  readonly derivedMeasures?: Readonly<Record<string, SemanticMetadata & WindowCatalogMetadata & {
    readonly label?: string;
    readonly description?: string;
    readonly approximate?: true;
  }>>;
  readonly metrics: Readonly<Record<string, SemanticMetadata & {
    readonly label?: string;
    readonly description?: string;
    readonly dimensions: readonly string[];
    readonly filters: readonly string[];
    readonly grains: readonly string[];
    readonly grain?: string;
  }>>;
  readonly filters: Readonly<Record<string, SemanticMetadata & {
    readonly field: string;
    readonly label?: string;
    readonly description?: string;
    readonly operators?: readonly string[];
    readonly valueType?: FieldType;
  }>>;
  readonly relationships: Readonly<Record<string, {
    readonly target: string;
    readonly queryable: boolean;
    readonly fields: readonly string[];
    readonly measures?: RecordShapedDataset['measures'];
  }>>;
  readonly segments?: Readonly<Record<string, { readonly label?: string; readonly description?: string }>>;
  readonly limits?: DatasetLimits;
}

export function optionalText<T extends { label?: string; description?: string }>(
  value: T,
): Pick<T, 'label' | 'description'> {
  return {
    ...(value.label !== undefined ? { label: value.label } : {}),
    ...(value.description !== undefined ? { description: value.description } : {}),
  } as Pick<T, 'label' | 'description'>;
}

/** Reduces a limits object to the four keys the agent-safe catalog publishes. */
export function normalizedLimits(limits: DatasetLimits | undefined): DatasetLimits {
  return {
    ...(limits?.maxDimensions !== undefined ? { maxDimensions: limits.maxDimensions } : {}),
    ...(limits?.maxMeasures !== undefined ? { maxMeasures: limits.maxMeasures } : {}),
    ...(limits?.maxFilters !== undefined ? { maxFilters: limits.maxFilters } : {}),
    ...(limits?.maxResultSize !== undefined ? { maxResultSize: limits.maxResultSize } : {}),
  };
}

export function datasetDescription(name: string, description?: string): string {
  return description ?? `${name} analytics dataset.`;
}

function snapshotDefaults(defaults: DatasetDefaults): DatasetDefaults {
  return {
    ...(defaults.dimensions !== undefined
      ? { dimensions: uniqueSorted(defaults.dimensions) }
      : {}),
    ...(defaults.timeGrain !== undefined ? { timeGrain: defaults.timeGrain } : {}),
  };
}

/** The dataset-level metadata every source projects the same way. */
function datasetMetadata(
  dataset: SemanticMetadata & {
    readonly freshness?: DatasetFreshness;
    readonly owner?: string;
    readonly defaults?: DatasetDefaults;
  },
): Partial<AgentCatalogDataset> {
  return {
    ...snapshotSemanticMetadata(dataset),
    ...(dataset.freshness !== undefined ? { freshness: { ...dataset.freshness } } : {}),
    ...(dataset.owner !== undefined ? { owner: dataset.owner } : {}),
    ...(dataset.defaults !== undefined ? { defaults: snapshotDefaults(dataset.defaults) } : {}),
  };
}

/**
 * The published dimension a dataset's `timeKey` refers to. `timeKey` names a
 * column, so it matches a dimension by name or by the column the dimension
 * reads (`occurredAt` over `occurred_at`). Null when no published dimension
 * reads it, so the agent is never pointed at a field it cannot select.
 */
export function timeDimensionName(
  timeKey: string | undefined,
  dimensions: RecordShapedDataset['dimensions'],
  published: ReadonlySet<string>,
): string | null {
  if (timeKey === undefined) return null;
  if (published.has(timeKey)) return timeKey;
  const byColumn = Object.entries(dimensions)
    .filter(([name, dimension]) => published.has(name) && dimension.column === timeKey)
    .map(([name]) => name)
    .sort(compareStrings);
  return byColumn[0] ?? null;
}

function sortedByName<T extends { name: string }>(items: T[]): T[] {
  return items.sort((left, right) => compareStrings(left.name, right.name));
}

/** Projects a `DatasetCatalog` or `ContractDataset` — they share one shape. */
export function recordDatasetToAgentDataset(dataset: RecordShapedDataset): AgentCatalogDataset {
  const dimensions: AgentCatalogDimension[] = sortedByName(
    Object.entries(dataset.dimensions)
      .filter(([, dimension]) => dimension.filterable || dimension.groupable)
      .map(([name, dimension]) => ({
        name,
        type: dimension.type,
        ...optionalText(dimension),
        ...snapshotSemanticMetadata(dimension),
        filterable: dimension.filterable,
        groupable: dimension.groupable,
      })),
  );
  const dimensionNames = new Set(dimensions.map(dimension => dimension.name));
  // A filter is only publishable when its backing dimension survived above;
  // otherwise it would name a field the agent cannot see or select.
  const filterNames = new Set(
    Object.entries(dataset.filters)
      .filter(([, filter]) => filter.valueType !== undefined && dimensionNames.has(filter.field))
      .map(([name]) => name),
  );

  return {
    name: dataset.name,
    description: datasetDescription(dataset.name, dataset.description),
    ...datasetMetadata(dataset),
    timeDimension: timeDimensionName(dataset.timeKey, dataset.dimensions, dimensionNames),
    dimensions,
    measures: sortedByName(
      [...Object.entries(dataset.measures), ...Object.entries(dataset.derivedMeasures ?? {}),
        ...Object.values(dataset.relationships).filter(relationship => relationship.queryable).flatMap(relationship => Object.entries(relationship.measures ?? {}))].map(([name, measure]) => ({
        name,
        ...optionalText(measure),
        ...windowCatalogMetadata(measure),
        ...snapshotSemanticMetadata(measure),
        ...(measure.approximate ? { approximate: true as const } : {}),
      })),
    ),
    metrics: sortedByName(
      Object.entries(dataset.metrics).map(([name, metric]) => ({
        name,
        ...optionalText(metric),
        ...snapshotSemanticMetadata(metric),
        dimensions: uniqueSorted(metric.dimensions.filter(item => dimensionNames.has(item))),
        filters: uniqueSorted(metric.filters.filter(item => filterNames.has(item))),
        grains: uniqueSorted(metric.grains),
        ...(metric.grain !== undefined ? { grain: metric.grain } : {}),
      })),
    ),
    filters: sortedByName(
      Object.entries(dataset.filters)
        .filter(([name]) => filterNames.has(name))
        .map(([name, filter]): AgentCatalogFilter => ({
          name,
          type: filter.valueType as FieldType,
          ...optionalText(filter),
          ...snapshotSemanticMetadata(filter),
          operators: uniqueSorted(filter.operators ?? []),
        })),
    ),
    relationships: sortedByName(
      Object.entries(dataset.relationships)
        .filter(([, relationship]) => relationship.queryable)
        .map(([name, relationship]) => ({
          name,
          target: relationship.target,
          fields: uniqueSorted(relationship.fields),
        })),
    ),
    ...(dataset.segments !== undefined && Object.keys(dataset.segments).length > 0 ? {
      segments: sortedByName(
        Object.entries(dataset.segments).map(([name, segment]) => ({ name, ...optionalText(segment) })),
      ),
    } : {}),
    limits: normalizedLimits(dataset.limits),
  };
}

/**
 * Projects a portable deployment contract dataset.
 *
 * Kept separate from `recordDatasetToAgentDataset`: the contract carries its
 * collections as arrays of named entries, and relationship fields are not
 * stored — they are derived from the target dataset's publishable dimensions.
 */
export function protocolDatasetToAgentDataset(
  dataset: ProtocolDatasetContract | ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDatasetContract | ProtocolDeploymentDatasetAnyVersion>,
): AgentCatalogDataset {
  const allowedFilters: readonly ProtocolDatasetFilter[] = datasetAllowedFilters(dataset);
  const segments = datasetSegments(dataset);
  // A derived measure that uses a window or shift measure, directly or through
  // another derived measure, also needs a grain and a bounded time range. The
  // contract records that only on the window and shift measures themselves.
  const timeBound = new Set<string>(
    dataset.measures
      .filter(measure => 'requiresTimeRange' in measure && measure.requiresTimeRange)
      .map(measure => String(measure.name)),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const measure of dataset.measures) {
      const uses = 'uses' in measure && Array.isArray(measure.uses) ? measure.uses : [];
      if (!timeBound.has(String(measure.name)) && uses.some(use => timeBound.has(String(use.measure)))) {
        timeBound.add(String(measure.name));
        grew = true;
      }
    }
  }
  const dimensions: AgentCatalogDimension[] = sortedByName(
    dataset.dimensions
      .filter(dimension => dimension.filterable || dimension.groupable)
      .map(dimension => ({
        name: dimension.name,
        type: dimension.type,
        ...optionalText(dimension),
        ...snapshotSemanticMetadata(dimension),
        filterable: dimension.filterable,
        groupable: dimension.groupable,
      })),
  );
  const dimensionNames = new Set<string>(dimensions.map(dimension => dimension.name));
  const dimensionTypes = new Map<string, FieldType>(
    dataset.dimensions.map(dimension => [dimension.name, dimension.type]),
  );
  const filterNames = new Set(
    allowedFilters
      .filter(filter => dimensionNames.has(String(filter.field)))
      .map(filter => String(filter.name)),
  );

  return {
    name: dataset.name,
    description: datasetDescription(dataset.name, dataset.description),
    ...datasetMetadata(dataset),
    timeDimension: dataset.timeField !== undefined && dimensionNames.has(String(dataset.timeField))
      ? String(dataset.timeField)
      : null,
    dimensions,
    measures: sortedByName(
      dataset.measures.map(measure => ({
        name: measure.name,
        ...optionalText(measure),
        // Contract 3 window, shift, nested and total measures.
        ...(('requiresTimeRange' in measure && measure.requiresTimeRange)
          || ('kind' in measure && (measure.kind === 'nested' || measure.kind === 'total'))
          ? windowCatalogMetadata(measure as WindowCatalogMetadata)
          : timeBound.has(String(measure.name)) ? { requiresTimeRange: true as const } : {}),
        ...snapshotSemanticMetadata(measure),
        ...('approximate' in measure && measure.approximate ? { approximate: true as const } : {}),
      })).concat(
        // RFC 0015: target base measures selectable through a to-one join, as
        // the datasets catalog lists them, under their qualified names.
        datasetRelationshipMeasures(dataset, datasets).map(({ name, measure }) => ({
          name: name as typeof measure.name,
          ...optionalText(measure),
          ...snapshotSemanticMetadata(measure),
          ...('approximate' in measure && measure.approximate ? { approximate: true as const } : {}),
        })),
      ),
    ),
    metrics: sortedByName(
      (dataset.metrics ?? []).map(metric => ({
        name: metric.name,
        ...optionalText(metric),
        ...snapshotSemanticMetadata(metric),
        dimensions: uniqueSorted(metric.dimensions.filter(name => dimensionNames.has(String(name)))),
        filters: uniqueSorted(metric.filters.filter(name => filterNames.has(String(name)))),
        grains: uniqueSorted(metric.grains),
        ...(metric.grain !== undefined ? { grain: metric.grain } : {}),
      })),
    ),
    filters: sortedByName(
      allowedFilters
        .filter(filter => filterNames.has(String(filter.name)))
        .map((filter): AgentCatalogFilter | undefined => {
          const type = dimensionTypes.get(String(filter.field));
          return type === undefined ? undefined : {
            name: filter.name,
            type,
            ...optionalText(filter),
            ...snapshotSemanticMetadata(filter),
            operators: uniqueSorted(filter.operators),
          };
        })
        .filter((filter): filter is AgentCatalogFilter => filter !== undefined),
    ),
    ...(segments.length > 0 ? {
      segments: sortedByName(segments.map(segment => ({ name: segment.name, ...optionalText(segment) }))),
    } : {}),
    relationships: sortedByName(
      dataset.relationships
        .filter(relationship => relationship.queryable)
        .map(relationship => ({
          name: relationship.name,
          target: relationship.target,
          fields: uniqueSorted(
            (datasets.get(relationship.target)?.dimensions ?? [])
              .filter(dimension => dimension.filterable || dimension.groupable)
              .map(dimension => `${relationship.name}.${dimension.name}`),
          ),
        })),
    ),
    limits: normalizedLimits(dataset.limits),
  };
}
