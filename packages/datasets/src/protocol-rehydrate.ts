import { sqlSourceFromContract } from './utils/sql-dataset-source.js';
/**
 * Rebuilds executable datasets from a portable deployment contract.
 *
 * The inverse of `protocol-adapter.ts`. Decision 0005 chose portable native
 * execution, which means a runtime resolves a dataset from the validated active
 * contract and plans the query with the existing semantic planner — no customer
 * module is loaded. This is the function that makes the contract executable.
 *
 * Rehydration deliberately routes through the public `dataset()` factory rather
 * than assembling an instance by hand, so a rebuilt dataset is constructed by
 * exactly the same code path as an authored one. That is what makes the
 * byte-identical SQL claim mitigated by construction rather than by review.
 */

import { alternateTimeKeys } from './utils/protocol-rehydrate-time-keys.js';
import type {
  ProtocolDatasetContract,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolDatasetDerivedMeasure,
  ProtocolDatasetMeasure,
  ProtocolDatasetMetric,
  ProtocolDatasetSegment,
  ProtocolDatasetShiftMeasure,
  ProtocolDatasetNestedMeasure,
  ProtocolDatasetTotalMeasure,
  ProtocolDatasetWindowMeasure,
  ProtocolExpression,
  ProtocolMetricDerivation,
} from '@hypequery/protocol';
import { datasetAllowedFilters, datasetSegments, isProtocolSqlSource, validateProtocolDeploymentContractAnyVersion } from '@hypequery/protocol';
import { dataset } from './dataset.js';
import type {
  AnyDatasetInstance,
  DatasetCachePolicy,
  DerivedMetricConfig,
  DerivedMeasureDefinition,
  DimensionDefinition,
  MeasureDefinition,
  MetricFilter,
  MetricHandle,
  RelationshipDefinition,
  SegmentDefinition,
  SemanticFilterDefinition,
  ShiftMeasureDefinition,
  NestedMeasureDefinition,
  TotalMeasureDefinition,
  TimeGrain,
  WindowMeasureDefinition,
} from './types.js';
import { rehydrateCompositeRelationshipJoin } from './utils/relationship-keys.js';
import { snapshotSemanticMetadata } from './utils/semantic-metadata.js';
import { withContractCapabilities } from './utils/protocol-metric-capabilities.js';
import { rehydrateDerivedFormula } from './utils/protocol-rehydrate-derivation.js';
import { rehydrateMeasureFilter, rehydrateMeasureFilterNode } from './utils/protocol-rehydrate-filters.js';
import { PUBLISHED_TIME_GRAINS } from './utils/portable-grains.js';
import { createShiftMeasure } from './utils/shift-measure-definition.js';
import { createNestedMeasure, createTotalMeasure } from './utils/multi-stage-measure-definition.js';
import { createWindowMeasure } from './utils/window-measure-definition.js';
import {
  UNSUPPORTED_CONTRACT_REASONS,
  type UnsupportedContractReason,
} from './utils/unsupported-contract-reasons.js';

export {
  UNSUPPORTED_CONTRACT_REASONS,
  type UnsupportedContractReason,
} from './utils/unsupported-contract-reasons.js';

/** A rebuilt dataset in the registry shape Serve, MCP, and the planner accept. */
export type RehydratedDataset = AnyDatasetInstance & {
  readonly metrics: Readonly<Record<string, MetricHandle>>;
};

export interface RehydrateProtocolDatasetsOptions {
  /**
   * Cache policy for the rebuilt datasets. Not carried by the contract — it is
   * an operational concern of whoever runs the query, not of the deployment.
   */
  readonly cache?: DatasetCachePolicy;
  /**
   * What to do with a metric portable execution cannot rebuild.
   *
   * `throw` (the default) refuses the whole contract, which is right when a
   * caller is checking whether a deployment is fully portable. `skip` omits
   * just that metric, which is what a runtime wants: one derived metric must
   * not make every other dataset in the deployment unexecutable. A caller that
   * skips is responsible for refusing the skipped target at the point of use.
   */
  readonly onUnsupportedMetric?: 'throw' | 'skip';
}

/**
 * Thrown when a contract describes something portable execution cannot rebuild.
 *
 * Callers map this onto the `unsupported-capability` invocation failure rather
 * than executing an approximation, as decision 0005 requires.
 */
export class UnsupportedContractFeatureError extends Error {
  readonly dataset: string;
  readonly feature: string;
  /** Which excluded surface this is; see `UNSUPPORTED_CONTRACT_REASONS`. */
  readonly reason: UnsupportedContractReason | undefined;

  constructor(
    datasetName: string,
    feature: string,
    detail: string,
    reason?: UnsupportedContractReason,
  ) {
    super(`Cannot rebuild ${feature} on dataset "${datasetName}": ${detail}`);
    this.name = 'UnsupportedContractFeatureError';
    this.dataset = datasetName;
    this.feature = feature;
    this.reason = reason;
  }
}

function rehydrateDimensions(
  contract: ProtocolDatasetContract,
): Record<string, DimensionDefinition> {
  const dimensions: Record<string, DimensionDefinition> = {};
  for (const dimension of contract.dimensions) {
    const name = String(dimension.name);
    const source = dimension.source;
    dimensions[name] = {
      __type: 'field_definition',
      ...snapshotSemanticMetadata(dimension),
      fieldType: dimension.type,
      label: dimension.label,
      description: dimension.description,
      // A column source always carries its column, including when it matches
      // the dimension name — the forward adapter defaults it, so dropping it
      // here would still round-trip but would lose an authored mapping.
      column: source.kind === 'column' ? source.column : undefined,
      sql: source.kind === 'column' ? undefined : source.sql,
      dependencies: source.kind === 'column' ? undefined : [...source.dependencies],
      filterable: dimension.filterable,
      groupable: dimension.groupable,
    };
  }
  return dimensions;
}

function rehydrateMeasure(
  datasetName: string,
  measure: ProtocolDatasetMeasure,
): MeasureDefinition {
  const filters = measure.filters.map((expression, index) => rehydrateMeasureFilterNode(
    expression,
    () => new UnsupportedContractFeatureError(
      datasetName,
      `measure "${String(measure.name)}"`,
      `fixed filter ${index} is not a field/operator/value comparison or an and/or/not of them`,
      UNSUPPORTED_CONTRACT_REASONS.measureFilterNotComparison,
    ),
  ));
  return {
    __type: 'measure_definition',
    ...snapshotSemanticMetadata(measure),
    aggregation: measure.aggregation,
    field: String(measure.field),
    ...(measure.stateFunction !== undefined ? { stateFunction: measure.stateFunction } : {}),
    ...(measure.argField !== undefined ? { argField: String(measure.argField) } : {}),
    ...(measure.level !== undefined ? { level: measure.level } : {}),
    ...(measure.sql !== undefined
      ? { sql: measure.sql.sql, dependencies: [...measure.sql.dependencies] }
      : {}),
    ...(measure.label !== undefined ? { label: measure.label } : {}),
    ...(measure.description !== undefined ? { description: measure.description } : {}),
    ...(filters.length > 0 ? { filters } : {}),
  };
}

function rehydrateDerivedMeasure(
  datasetName: string,
  measure: ProtocolDatasetDerivedMeasure,
): DerivedMeasureDefinition {
  return {
    __type: 'derived_measure_definition',
    ...snapshotSemanticMetadata(measure),
    uses: Object.fromEntries(measure.uses.map(input => [String(input.alias), String(input.measure)])),
    formula: rehydrateDerivedFormula(
      { inputs: [], expression: measure.expression },
      reason => new UnsupportedContractFeatureError(
        datasetName,
        `measure "${measure.name}"`,
        reason,
        UNSUPPORTED_CONTRACT_REASONS.unsupportedFormula,
      ),
    ),
    ...(measure.label !== undefined ? { label: measure.label } : {}),
    ...(measure.description !== undefined ? { description: measure.description } : {}),
  };
}

type ProtocolTimeMeasure = ProtocolDatasetWindowMeasure | ProtocolDatasetShiftMeasure;

/** A contract 3 window or shift measure, rebuilt through the authoring factories. */
function rehydrateTimeMeasure(measure: ProtocolTimeMeasure): WindowMeasureDefinition | ShiftMeasureDefinition {
  const options = {
    ...snapshotSemanticMetadata(measure),
    ...(measure.label !== undefined ? { label: measure.label } : {}),
    ...(measure.description !== undefined ? { description: measure.description } : {}),
  };
  const base = String(measure.measure);
  if (measure.kind === 'shift') {
    return createShiftMeasure(base, { amount: measure.interval.amount, unit: measure.interval.unit }, options);
  }
  const mode = measure.trailing !== undefined
    ? { trailing: { amount: measure.trailing.amount, unit: measure.trailing.unit } }
    : measure.toDate !== undefined
      ? { toDate: measure.toDate }
      : { cumulative: true as const };
  return createWindowMeasure(base, mode, options);
}

type ProtocolMultiStageMeasure = ProtocolDatasetNestedMeasure | ProtocolDatasetTotalMeasure;

/** A contract 3 nested or total measure (RFC 0034), rebuilt through the authoring factories. */
function rehydrateMultiStageMeasure(measure: ProtocolMultiStageMeasure): NestedMeasureDefinition | TotalMeasureDefinition {
  const options = {
    ...snapshotSemanticMetadata(measure),
    ...(measure.label !== undefined ? { label: measure.label } : {}),
    ...(measure.description !== undefined ? { description: measure.description } : {}),
  };
  const input = String(measure.measure);
  if (measure.kind === 'nested') {
    return createNestedMeasure(input, {
      ...options,
      grain: measure.grain.map(String),
      ...(measure.timeGrain !== undefined ? { timeGrain: measure.timeGrain } : {}),
      ...(measure.fillTimeGrain === true ? { fillTimeGrain: true } : {}),
      then: measure.then,
    });
  }
  const filters = measure.removeFilters === true ? { removeFilters: true } : {};
  return createTotalMeasure(input, measure.keep !== undefined
    ? { ...options, ...filters, keep: measure.keep.map(String) }
    : { ...options, ...filters, exclude: (measure.exclude ?? []).map(String) });
}

/**
 * A segment's predicate as the AND list of comparisons a local segment holds.
 * Publishing only emits a comparison or an `and` of comparisons; `or`, `not`
 * and anything else has no local segment form, so it is refused rather than
 * rebuilt as a different predicate.
 */
function segmentConditions(
  datasetName: string,
  segment: ProtocolDatasetSegment,
  expression: ProtocolExpression,
): MetricFilter[] {
  const unsupported = () => new UnsupportedContractFeatureError(
    datasetName,
    `segment "${String(segment.name)}"`,
    'its predicate is not an and of field/operator/value comparisons',
    UNSUPPORTED_CONTRACT_REASONS.segmentPredicateNotConjunction,
  );
  if (expression.kind === 'logical') {
    if (expression.operator !== 'and') throw unsupported();
    return expression.operands.flatMap(operand => segmentConditions(datasetName, segment, operand));
  }
  return [rehydrateMeasureFilter(expression, unsupported)];
}

function rehydrateSegments(
  datasetName: string,
  segments: readonly ProtocolDatasetSegment[] | undefined,
): Record<string, SegmentDefinition> {
  return Object.fromEntries((segments ?? []).map(segment => [String(segment.name), {
    filters: segmentConditions(datasetName, segment, segment.predicate),
    ...(segment.label !== undefined ? { label: segment.label } : {}),
    ...(segment.description !== undefined ? { description: segment.description } : {}),
  }]));
}

function rehydrateFilters(
  contract: ProtocolDatasetContract,
): Record<string, SemanticFilterDefinition> {
  const filters: Record<string, SemanticFilterDefinition> = {};
  for (const filter of contract.filters) {
    filters[String(filter.name)] = {
      __type: 'filter_definition',
      ...snapshotSemanticMetadata(filter),
      field: String(filter.field),
      operators: [...filter.operators],
      ...(filter.label !== undefined ? { label: filter.label } : {}),
      ...(filter.description !== undefined ? { description: filter.description } : {}),
    } as SemanticFilterDefinition;
  }
  return filters;
}

function rehydrateRelationships(
  contract: ProtocolDatasetContract,
  resolve: (target: string) => AnyDatasetInstance,
): Record<string, RelationshipDefinition> {
  const relationships: Record<string, RelationshipDefinition> = {};
  for (const relationship of contract.relationships) {
    const target = String(relationship.target);
    const from = String(relationship.from);
    const to = String(relationship.to);
    const compositeJoin = relationship.keys
      ? rehydrateCompositeRelationshipJoin(
        from,
        to,
        relationship.keys.map(key => ({ from: String(key.from), to: String(key.to) })),
      )
      : undefined;
    relationships[String(relationship.name)] = {
      __type: 'relationship',
      kind: relationship.kind,
      // Resolved on call: datasets in one contract may reference each other, so
      // the target may not be built yet when this relationship is created.
      target: () => resolve(target),
      from,
      to,
      ...compositeJoin,
    };
  }
  return relationships;
}

/**
 * Identity of an aggregation, used to bind a metric back to the measure it was
 * built from.
 *
 * Aggregation and field alone are not enough: two measures may share both and
 * differ only by their fixed filters — `sum(amount)` and `sum(amount) where
 * status = 'paid'`. Matching on the looser key binds the metric to whichever
 * measure happens to sort first and silently changes the SQL it emits.
 */
function aggregationKey(value: {
  readonly aggregation: string;
  readonly field: unknown;
  readonly argField?: unknown;
  readonly level?: number;
  readonly filters?: readonly unknown[];
}): string {
  return JSON.stringify([
    value.aggregation,
    String(value.field),
    value.argField === undefined ? null : String(value.argField),
    value.level ?? null,
    value.filters ?? [],
  ]);
}

/**
 * The declared measure an aggregate expression was built from.
 *
 * A metric's expression names an aggregation and a field, not the measure that
 * produced it, so the measure is recovered by matching aggregation identity.
 */
function measureForAggregate(
  instance: AnyDatasetInstance,
  contract: ProtocolDatasetContract,
  subject: string,
  expression: ProtocolExpression,
): string {
  if (expression.kind !== 'aggregate') {
    throw new UnsupportedContractFeatureError(
      instance.name,
      subject,
      `expected an aggregate expression, received "${expression.kind}"`,
      UNSUPPORTED_CONTRACT_REASONS.expressionNotAggregate,
    );
  }
  const field = String(expression.field);
  const candidates = contract.measures.filter(measure => (
    aggregationKey(measure) === aggregationKey(expression)
  ));
  if (candidates.length === 0) {
    throw new UnsupportedContractFeatureError(
      instance.name,
      subject,
      `no declared measure matches ${expression.aggregation}(${field})`,
      UNSUPPORTED_CONTRACT_REASONS.noMatchingMeasure,
    );
  }
  // A metric expression carries no raw SQL, so two measures that share an
  // aggregation identity but override SQL differently are indistinguishable in
  // this dataset snapshot. Binding to either would guess which SQL to emit.
  const distinctSql = new Set(candidates.map(measure => measure.sql?.sql ?? null));
  if (distinctSql.size > 1) {
    throw new UnsupportedContractFeatureError(
      instance.name,
      subject,
      `${candidates.map(measure => `"${String(measure.name)}"`).join(' and ')} share `
      + `${expression.aggregation}(${field}) but emit different SQL, so the contract cannot `
      + 'say which one this metric was built from',
      UNSUPPORTED_CONTRACT_REASONS.ambiguousMeasureSql,
    );
  }
  return String(candidates[0].name);
}

/**
 * Rebuilds the `uses` map and formula of a derived metric.
 *
 * Each input becomes a base metric named by its alias, because that alias is
 * what both plan builders emit as the column of the intermediate aggregate.
 */
function derivedMetricConfig(
  instance: AnyDatasetInstance,
  contract: ProtocolDatasetContract,
  subject: string,
  derivation: ProtocolMetricDerivation,
): DerivedMetricConfig {
  const unsupported = (reason: string) => new UnsupportedContractFeatureError(
    instance.name,
    subject,
    reason,
    UNSUPPORTED_CONTRACT_REASONS.unsupportedFormula,
  );
  const uses = Object.fromEntries(derivation.inputs.map(input => {
    const alias = String(input.alias);
    return [
      alias,
      instance.metric(alias, {
        measure: measureForAggregate(instance, contract, `${subject} input "${alias}"`, input.expression),
      }),
    ];
  })) as DerivedMetricConfig['uses'];
  return { uses, formula: rehydrateDerivedFormula(derivation, unsupported) };
}

function rehydrateMetric(
  instance: AnyDatasetInstance,
  contract: ProtocolDatasetContract,
  metric: ProtocolDatasetMetric,
): MetricHandle {
  const name = String(metric.name);
  const subject = `metric "${name}"`;
  const derived = metric.expression.kind !== 'aggregate';
  if (derived && metric.derivation === undefined) {
    // The inlined expression states what a derived metric means but drops the
    // aliases its SQL is written in terms of. Without them a rebuild computes
    // the same number through different SQL, which decision 0005 excludes.
    throw new UnsupportedContractFeatureError(
      instance.name,
      subject,
      'a derived metric requires its authored formula, which this contract does not carry',
      UNSUPPORTED_CONTRACT_REASONS.derivedMetricWithoutFormula,
    );
  }

  const metadata = {
    ...snapshotSemanticMetadata(metric),
    ...(metric.label !== undefined ? { label: metric.label } : {}),
    ...(metric.description !== undefined ? { description: metric.description } : {}),
  };
  const base = (metric.derivation === undefined
    ? instance.metric(name, {
      measure: measureForAggregate(instance, contract, subject, metric.expression),
      ...metadata,
    })
    : instance.metric(name, {
      ...derivedMetricConfig(instance, contract, subject, metric.derivation),
      ...metadata,
    })) as MetricHandle;
  const handle = metric.grain === undefined
    ? base
    : (base as { by(grain: TimeGrain): MetricHandle }).by(metric.grain as TimeGrain);
  return withContractCapabilities(handle, metric);
}

/**
 * Rebuild every dataset in a validated deployment contract.
 *
 * Datasets are returned keyed by contract name with their named metrics
 * attached, which is the registry shape `getDatasetCatalog`,
 * `projectAgentSafeCatalog`, and `DatasetClient` already accept.
 */
export function rehydrateProtocolDatasets(
  contracts: readonly (ProtocolDatasetContract | ProtocolDeploymentDatasetAnyVersion)[],
  options: RehydrateProtocolDatasetsOptions = {},
): Readonly<Record<string, RehydratedDataset>> {
  const normalized = contracts.map(contract => {
    const measures = contract.measures as readonly (
      ProtocolDatasetMeasure | ProtocolDatasetDerivedMeasure | ProtocolTimeMeasure
    )[];
    const derived = measures.filter(
      (measure): measure is ProtocolDatasetDerivedMeasure => 'kind' in measure && measure.kind === 'derived',
    );
    const timed = measures.filter(
      (measure): measure is ProtocolTimeMeasure => 'kind' in measure && (measure.kind === 'window' || measure.kind === 'shift'),
    );
    const multiStage = (measures as readonly object[]).filter(
      (measure): measure is ProtocolMultiStageMeasure => 'kind' in measure && (measure.kind === 'nested' || measure.kind === 'total'),
    );
    const base = {
      ...contract,
      measures: measures.filter((measure): measure is ProtocolDatasetMeasure => !('kind' in measure)),
      filters: datasetAllowedFilters(contract),
      metrics: (contract as ProtocolDatasetContract).metrics ?? [],
    } as ProtocolDatasetContract;
    return { base, derived, timed, multiStage, segments: datasetSegments(contract) };
  });
  const instances = new Map<string, AnyDatasetInstance>();
  const registry = new Map<string, RehydratedDataset>();
  // Relationship targets resolve to the published entry, not the bare instance
  // built below, so a caller that follows a relationship lands on the same
  // object the registry exposes. Safe because `target()` is only called after
  // the registry is complete.
  const resolve = (target: string): AnyDatasetInstance => {
    const instance = registry.get(target) ?? instances.get(target);
    if (!instance) {
      // The deployment validator already rejects a dangling relationship, so
      // reaching this means the caller passed a partial contract.
      throw new UnsupportedContractFeatureError(
        target,
        'relationship target',
        `dataset "${target}" is not part of the supplied contract`,
        UNSUPPORTED_CONTRACT_REASONS.relationshipTargetMissing,
      );
    }
    return instance;
  };

  for (const { base: contract, derived, timed, multiStage, segments } of normalized) {
    const name = String(contract.name);
    const instance = dataset(name, {
      source: isProtocolSqlSource(contract.source) ? sqlSourceFromContract(contract.source) : contract.source,
      ...(contract.rowResolution === undefined ? {} : { rowResolution: contract.rowResolution }),
      ...snapshotSemanticMetadata(contract),
      ...(contract.description !== undefined ? { description: contract.description } : {}),
      ...(contract.owner !== undefined ? { owner: contract.owner } : {}),
      ...(contract.freshness !== undefined ? { freshness: { ...contract.freshness } } : {}),
      ...(contract.defaults !== undefined ? { defaults: {
        ...contract.defaults,
        ...(contract.defaults.dimensions !== undefined ? { dimensions: [...contract.defaults.dimensions] } : {}),
      } } : {}),
      ...(contract.tenant.kind === 'required' ? { tenantKey: contract.tenant.field } : {}),
      // A published dataset accepts every grain the planner buckets on; the
      // invocation version decides whether a caller may ask for sub-day ones.
      ...(contract.timeField !== undefined
        ? { timeKey: String(contract.timeField), timeGrains: PUBLISHED_TIME_GRAINS }
        : {}),
      ...(contract.events === undefined ? {} : {
        events: {
          entity: String(contract.events.entity),
          ...(contract.events.event === undefined ? {} : { event: String(contract.events.event) }),
        },
      }),
      // RFC 0029: contract 3 alternate axes are the dataset's `timeKeys`.
      ...alternateTimeKeys(contract),
      dimensions: rehydrateDimensions(contract),
      measures: Object.fromEntries([
        ...contract.measures.map(measure => [
          String(measure.name), rehydrateMeasure(name, measure),
        ] as const),
        ...timed.map(measure => [String(measure.name), rehydrateTimeMeasure(measure)] as const),
        ...multiStage.map(measure => [String(measure.name), rehydrateMultiStageMeasure(measure)] as const),
        ...derived.map(measure => [
          String(measure.name), rehydrateDerivedMeasure(name, measure),
        ] as const),
      ]),
      ...(segments !== undefined && segments.length > 0
        ? { segments: rehydrateSegments(name, segments) }
        : {}),
      filters: rehydrateFilters(contract),
      relationships: rehydrateRelationships(contract, resolve),
      ...(contract.limits !== undefined ? { limits: { ...contract.limits } } : {}),
      ...(options.cache !== undefined ? { cache: options.cache } : {}),
    } as Parameters<typeof dataset>[1]) as unknown as AnyDatasetInstance;
    instances.set(name, instance);
  }

  for (const { base: contract } of normalized) {
    const name = String(contract.name);
    const instance = instances.get(name) as AnyDatasetInstance;
    const metrics: Record<string, MetricHandle> = {};
    for (const metric of contract.metrics ?? []) {
      try {
        metrics[String(metric.name)] = rehydrateMetric(instance, contract, metric);
      } catch (error) {
        if (options.onUnsupportedMetric !== 'skip'
          || !(error instanceof UnsupportedContractFeatureError)) {
          throw error;
        }
      }
    }
    const published: RehydratedDataset = { ...instance, metrics };
    registry.set(name, published);
  }
  // Object.fromEntries defines "__proto__" as an own property, unlike assignment to {}.
  return Object.fromEntries(registry);
}

/** Strict contract 2 or 3 reader that returns executable datasets without metric handles. */
export function rehydrateProtocolDeploymentContract(
  input: unknown,
  options: RehydrateProtocolDatasetsOptions = {},
): Readonly<Record<string, RehydratedDataset>> {
  const contract: ProtocolDeploymentContractAnyVersion = validateProtocolDeploymentContractAnyVersion(input);
  return rehydrateProtocolDatasets(contract.datasets, options);
}
