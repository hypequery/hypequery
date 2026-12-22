import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
} from "@hypequery/protocol";
import {
  impliedFilterNames,
  queryUsesOnlyVisibleFields,
  visibleFieldsOf,
  type VisibleFields,
} from "@/lib/embed-access/field-visibility";
import { reachesOnlyAllowedDatasets } from "@/lib/embed-access/relationship-references";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";
import { sharedFilterNames } from "@hypequery/embed/internal/dashboard-lib/tile-query";
import type { AnalysisDocument } from "./document";

/**
 * Whether any tile reaches a dataset or field outside the permission set,
 * directly or through a one-hop join, against the published contract. A
 * hidden target and a missing one are answered the same. Without a published
 * contract nothing can be checked, so any tile is refused.
 */
export function analysisOutsidePermission(
  document: AnalysisDocument,
  permission: EmbedPermissionSetDatasets,
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
): boolean {
  return (
    tilesOutsidePermission(document.tiles, permission, deployment).length > 0 ||
    sharedFiltersHidden(document, permission, deployment)
  );
}

/** Every dataset and field the contract has, as one end user with access to everything would see it. */
function contractFields(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  datasets: ReadonlyMap<string, ProtocolDeploymentDatasetAnyVersion>,
) {
  const everything = Object.fromEntries(
    [...datasets.keys()].map((name) => [name, { dimensions: "*", measures: "*" } as const]),
  );
  return visibleFieldsOf(dataset, datasets, everything)!;
}

/**
 * The visible fields, widened to everything the contract no longer has: what
 * a viewer may see of a shared analysis, where a removed field is drift
 * (shown as broken) rather than something hidden from them.
 */
function visibleOrGone(visible: VisibleFields, all: VisibleFields): VisibleFields {
  const widen = (shown: ReadonlySet<string>, exists: ReadonlySet<string>) =>
    ({ has: (name: string) => shown.has(name) || !exists.has(name) }) as ReadonlySet<string>;
  return {
    dimensions: widen(visible.dimensions, all.dimensions),
    measures: widen(visible.measures, all.measures),
    filters: widen(visible.filters, all.filters),
    relationships: widen(visible.relationships, all.relationships),
    timeField: visible.timeField || !all.timeField,
    // A segment the viewer may apply, or one the contract no longer has (none before contract 3).
    segments: widen(visible.segments ?? new Set(), all.segments ?? new Set()),
  };
}

/**
 * Whether a shared filter is on a field the contract declares for one of the
 * document's datasets but the permission set hides there. Filters no dataset
 * declares any more are drift, reported as broken filters.
 */
export function sharedFiltersHidden(
  document: AnalysisDocument,
  permission: EmbedPermissionSetDatasets,
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
): boolean {
  if (!deployment || document.filters.length === 0) return false;
  const datasets = new Map(deployment.datasets.map((dataset) => [String(dataset.name), dataset]));
  const names = new Set(document.tiles.map((tile) => tile.dataset));
  return [...names].some((name) => {
    const dataset = datasets.get(name);
    if (!dataset) return false;
    const all = contractFields(dataset, datasets);
    const visible = visibleFieldsOf(dataset, datasets, permission);
    return sharedFilterNames(document.filters).some(
      (name) => all.filters.has(name) && !visible?.filters.has(name),
    );
  });
}

/**
 * Whether a shared analysis shows a viewer anything their permission set
 * hides: a dataset outside it, or a field, join or shared filter the contract
 * has but hides from them. Unlike a save, drift doesn't count: a tile the
 * contract can no longer run is shown broken, as it is to its owner.
 */
export function analysisHiddenFromViewer(
  document: AnalysisDocument,
  permission: EmbedPermissionSetDatasets,
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
): boolean {
  if (document.tiles.some((tile) => !Object.hasOwn(permission, tile.dataset))) return true;
  if (!deployment) return false;
  const datasets = new Map(deployment.datasets.map((dataset) => [String(dataset.name), dataset]));
  const tileHidden = document.tiles.some((tile) => {
    const dataset = datasets.get(tile.dataset);
    if (!dataset) return false;
    const visible = visibleFieldsOf(dataset, datasets, permission);
    if (!visible) return true;
    return !queryUsesOnlyVisibleFields(
      tile.query,
      visibleOrGone(visible, contractFields(dataset, datasets)),
      impliedFilterNames(dataset),
    );
  });
  return tileHidden || sharedFiltersHidden(document, permission, deployment);
}

/** The tiles, of those given, that reach outside the permission set. */
export function tilesOutsidePermission<Tile extends AnalysisDocument["tiles"][number]>(
  tiles: readonly Tile[],
  permission: EmbedPermissionSetDatasets,
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
): Tile[] {
  const allowed = new Set(Object.keys(permission));
  const datasets = new Map(
    (deployment?.datasets ?? []).map((dataset) => [String(dataset.name), dataset]),
  );
  return tiles.filter((tile) => {
    if (!allowed.has(tile.dataset) || !deployment) return true;
    const dataset = datasets.get(tile.dataset);
    if (!dataset || !reachesOnlyAllowedDatasets(dataset, tile.query, allowed)) return true;
    const visible = visibleFieldsOf(dataset, datasets, permission);
    return (
      !visible || !queryUsesOnlyVisibleFields(tile.query, visible, impliedFilterNames(dataset))
    );
  });
}
