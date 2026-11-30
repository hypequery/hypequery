/**
 * What one principal is allowed to see of a deployment contract.
 *
 * Discovery and execution must agree about who may reach what. The data plane
 * already decides that per call, from the endpoint policy on the target; a
 * gateway listing tools has to make the same decision over the whole contract,
 * before any call exists. Restating the rule there would put an authorization
 * predicate in two packages, and the copy that drifts is the one that leaks.
 *
 * The projection narrows, never widens: it can remove a target a principal may
 * not reach, and can never add one or loosen a policy. Feeding the result to
 * catalog projection or schema compilation therefore cannot advertise something
 * execution would refuse.
 */

import type {
  ProtocolAccessPolicy,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolEndpointPolicy,
  ProtocolExpression,
  ProtocolQualifiedIdentifier,
  ProtocolVisibleDatasetFields,
} from '@hypequery/protocol';
import {
  datasetAllowedFilters,
  resolveProtocolVisibleDatasetFields,
  validateProtocolDeploymentContractAtLowestVersion,
  validateProtocolFieldVisibility,
  withDatasetAllowedFilters,
} from '@hypequery/protocol';
import type { DeploymentDataPlanePrincipal } from './principal.js';
import { missing } from './utils/required-access.js';
import { selectableRelationshipMeasures } from './utils/relationship-measures.js';
import { concealDimension, narrowDatasetToVisible } from './utils/visibility-projection.js';

/**
 * Whether a principal satisfies an access policy.
 *
 * Shares `missing` with the semantic data plane rather than restating it, which
 * is the whole point of this module existing in Core: one predicate, so
 * discovery cannot come to answer differently than execution.
 */
export function satisfiesDeploymentAccess(
  access: ProtocolAccessPolicy,
  principal: DeploymentDataPlanePrincipal | null,
): boolean {
  if (access.kind === 'public') return true;
  if (!principal) return false;
  return !missing(access.roles, principal.roles) && !missing(access.scopes, principal.scopes);
}

/** Whether a principal may reach a target published under this endpoint policy. */
export function isDeploymentEndpointAuthorized(
  endpoint: ProtocolEndpointPolicy | undefined,
  principal: DeploymentDataPlanePrincipal | null,
): boolean {
  // An absent endpoint is not a permissive one. A contract may describe a
  // dataset it never published, and an unpublished target is unreachable for
  // everyone — which is how the data plane's own target resolution reads it.
  return endpoint !== undefined && satisfiesDeploymentAccess(endpoint.access, principal);
}

/**
 * Narrows a dataset retained only to support a join.
 *
 * The principal cannot address this dataset, so advertising it whole would
 * publish the name and type of every dimension, filter, and measure on it.
 * What a join actually reaches is the target's dimensions — `resolveDataset`
 * offers each groupable one as `<relationship>.<name>` and each filterable one
 * under the full operator set — so those stay and everything else goes. Under
 * a visibility policy, only the dimensions the target's own entry shows stay.
 *
 * A dataset no queryable relationship reaches keeps nothing but its time field,
 * which the planner reads for every grained query. It is retained at all only
 * because a relationship names it and the contract would not validate without
 * it.
 */
/**
 * A measure filter with each declared-filter name replaced by the field that
 * filter reads, so it means the same once the declared filters are dropped.
 */
function resolveFilterNames(
  expression: ProtocolExpression,
  named: ReadonlyMap<string, ProtocolQualifiedIdentifier>,
): ProtocolExpression {
  if (expression.kind === 'logical') {
    return expression.operator === 'not'
      ? { ...expression, operand: resolveFilterNames(expression.operand, named) }
      : { ...expression, operands: expression.operands.map(operand => resolveFilterNames(operand, named)) };
  }
  if (expression.kind === 'comparison' && expression.left.kind === 'reference') {
    const field = named.get(String(expression.left.name));
    return field === undefined ? expression : { ...expression, left: { kind: 'reference', name: field } };
  }
  return expression;
}

function narrowToJoin(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  reachable: boolean,
  joinable?: ReadonlySet<string>,
  traversable: ReadonlySet<string> = new Set(),
): ProtocolDeploymentDatasetAnyVersion {
  // `defaults` describes how to query the dataset directly, which is exactly
  // what this principal may not do. Segments select rows of a direct query too.
  // Event operations (RFC 0027) are direct queries too.
  const { defaults: _defaults, endpoint: _endpoint, events: _events, ...rest } = dataset;
  // Alternate time axes, like segments, only shape a direct query.
  const { segments: _segments, alternateTimeFields: _alternates, ...withoutSegments } = rest as typeof rest & {
    segments?: unknown;
    alternateTimeFields?: unknown;
  };
  const timeField = dataset.timeField === undefined ? undefined : String(dataset.timeField);
  // The declared filters are dropped below, so a retained measure's fixed
  // filter that names one is rewritten to the field it reads.
  const named = new Map(datasetAllowedFilters(dataset).map(filter => [String(filter.name), filter.field]));
  return withDatasetAllowedFilters({
    ...withoutSegments,
    dimensions: reachable
      ? dataset.dimensions.map(dimension => (
          joinable === undefined || joinable.has(String(dimension.name))
            ? dimension
            : concealDimension(dimension)
        ))
      : dataset.dimensions.filter(dimension => String(dimension.name) === timeField),
    // RFC 0015: a base measure a published dataset may select through a join.
    measures: reachable
      ? (dataset.measures as readonly { readonly name: unknown; readonly filters?: readonly ProtocolExpression[] }[])
        .filter(measure => traversable.has(String(measure.name)))
        .map(measure => (measure.filters === undefined || measure.filters.length === 0
          ? measure
          : { ...measure, filters: measure.filters.map(filter => resolveFilterNames(filter, named)) }))
      : [],
  } as unknown as ProtocolDeploymentDatasetAnyVersion, []);
}

export interface AuthorizedDeploymentProjection {
  /**
   * A valid contract narrowed to what the principal may see, including any
   * dataset retained only to support a join. A contract 3 whose narrowing
   * leaves no contract 3 feature is returned as contract 2 (RFC 0015).
   */
  readonly contract: ProtocolDeploymentContractAnyVersion;
  /**
   * Datasets addressable as a `query_dataset` target, in contract order.
   *
   * Narrower than `contract.datasets`, which also holds datasets retained only
   * to support a join. Always read this before advertising anything: catalog
   * projection and rehydration enumerate every dataset they are given and
   * neither consults an endpoint, so handing them the whole contract would
   * advertise a supporting dataset and disclose its shape to a principal with
   * no access to it.
   */
  readonly queryable: readonly string[];
}

export interface AuthorizedDeploymentProjectionOptions {
  /**
   * A `hypequery-field-visibility` record for this principal (RFC 0019),
   * validated here exactly as the data plane validates it. A dataset it hides
   * is not published; fields it hides are not offered.
   */
  readonly visibility?: unknown;
}

/**
 * Projects the contract down to what `principal` may see.
 *
 * A dataset is *published* when the principal may address it directly, and
 * *supporting* when something published still needs it to stay coherent — the
 * target of a relationship. A supporting dataset loses its endpoint and keeps
 * only what a join reaches, so a relationship can still be traversed exactly as
 * execution would traverse it while the dataset itself is not offered as a
 * target.
 *
 * Dropping a relationship target instead would be the tempting alternative and
 * is wrong twice: it would invalidate the relationship that names it, and it
 * would advertise less than the data plane permits, since a one-hop join is
 * governed by the endpoint of the dataset being queried, not by the target's.
 *
 * The contract and the target list are returned separately rather than as one
 * contract because nothing downstream reads an endpoint.
 * `projectAgentSafeCatalog` and `rehydrateProtocolDatasets` enumerate whatever
 * they are handed, so an unpublished dataset left in the contract they see is
 * an advertised one.
 *
 * The contract is revalidated. Callers hand it to catalog projection, schema
 * compilation, and rehydration, all of which assume a valid contract; a
 * projection that could emit an invalid one would move that failure to whatever
 * read it next.
 */
export function projectAuthorizedDeploymentContract(
  contract: ProtocolDeploymentContractAnyVersion,
  principal: DeploymentDataPlanePrincipal | null,
  options: AuthorizedDeploymentProjectionOptions = {},
): AuthorizedDeploymentProjection {
  const byName = new Map<string, ProtocolDeploymentDatasetAnyVersion>(
    contract.datasets.map(dataset => [String(dataset.name), dataset]),
  );
  const visibility = options.visibility === undefined
    ? undefined
    : validateProtocolFieldVisibility(options.visibility);
  const visibleIn = (dataset: ProtocolDeploymentDatasetAnyVersion): ProtocolVisibleDatasetFields | null | undefined => (
    visibility === undefined
      ? undefined
      : resolveProtocolVisibleDatasetFields(dataset, byName, visibility)
  );

  // Each published dataset as the principal sees it. Narrowing comes first,
  // because a relationship it drops must not keep its target in the contract.
  const projected = new Map<string, ProtocolDeploymentDatasetAnyVersion>();
  // Target dataset -> its measures some published dataset selects through a join.
  const traversable = new Map<string, Set<string>>();
  for (const dataset of contract.datasets) {
    if (!isDeploymentEndpointAuthorized(dataset.endpoint, principal)) continue;
    const visible = visibleIn(dataset);
    if (visible === null) continue;
    const narrowed = visible ? narrowDatasetToVisible(dataset, visible) : dataset;
    projected.set(String(dataset.name), narrowed);
    for (const qualified of selectableRelationshipMeasures(narrowed, byName)) {
      if (visible && visible.relationshipMeasures?.has(qualified) !== true) continue;
      const [relationship, measure] = qualified.split('.');
      const target = String(narrowed.relationships.find(entry => String(entry.name) === relationship)!.target);
      traversable.set(target, (traversable.get(target) ?? new Set()).add(measure));
    }
  }
  const published = new Set(projected.keys());
  const relationshipsOf = (name: string) => (
    projected.get(name)?.relationships ?? byName.get(name)!.relationships
  );

  const required = new Set<string>();
  const require = (name: string) => {
    if (required.has(name) || !byName.has(name)) return;
    required.add(name);
    // Transitive: a retained target has relationships of its own, and every
    // target named in the contract has to still be there for it to validate.
    for (const relationship of relationshipsOf(name)) {
      require(String(relationship.target));
    }
  };
  for (const name of published) require(name);

  // What each dataset is reachable *as a join target* for. Reach extends one
  // queryable hop — `resolveDataset` does not recurse — and only from a dataset
  // the principal can address, so a dataset retained purely so the contract
  // validates passes none of it on.
  const reachable = new Set<string>();
  for (const name of published) {
    for (const relationship of relationshipsOf(name)) {
      if (relationship.queryable) reachable.add(String(relationship.target));
    }
  }

  // What a join may reach on a target: the dimensions its own policy entry
  // shows. A relationship to a target without one was already dropped above.
  const joinable = (dataset: ProtocolDeploymentDatasetAnyVersion) => {
    if (visibility === undefined) return undefined;
    const entry = Object.hasOwn(visibility.datasets, String(dataset.name))
      ? visibility.datasets[String(dataset.name)]
      : undefined;
    if (entry === undefined) return new Set<string>();
    return entry.dimensions === '*'
      ? new Set(dataset.dimensions.map(dimension => String(dimension.name)))
      : new Set(entry.dimensions);
  };

  const datasets = (contract.datasets as readonly ProtocolDeploymentDatasetAnyVersion[])
    .filter(dataset => required.has(String(dataset.name)))
    .map(dataset => (
      projected.get(String(dataset.name))
        ?? narrowToJoin(
          dataset, reachable.has(String(dataset.name)), joinable(dataset), traversable.get(String(dataset.name)),
        )
    ));

  return Object.freeze({
    contract: validateProtocolDeploymentContractAtLowestVersion({ ...contract, datasets }),
    queryable: Object.freeze(datasets
      .filter(dataset => published.has(String(dataset.name)))
      .map(dataset => String(dataset.name))),
  });
}
