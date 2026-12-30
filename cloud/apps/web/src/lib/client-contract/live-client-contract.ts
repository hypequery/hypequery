import { buildClientContract } from "@hypequery/datasets";
import {
  validateProtocolDeploymentContract,
  type PreparedProtocolClientContract,
  type ProtocolDeploymentContract,
} from "@hypequery/protocol";
import {
  isBaseMeasure,
  isDerivedMeasure,
  queryFieldsFor,
  type AnyContract,
  type AnyMeasure,
} from "@/lib/contracts";
import { isApproximateMeasure } from "@/lib/datasets/contract-features";

/**
 * What the app's data plane enforces on every dataset query (Core's
 * `createDeploymentSemanticDataPlane` defaults, which the executor keeps), so
 * a generated client never offers a query the gateway would refuse. Each
 * dataset's own limits and endpoint `maxLimit` narrow these further.
 */
export const CLOUD_CLIENT_CONTRACT_PROFILE = {
  // A query without a limit returns up to the row budget.
  defaultLimit: 10_000,
  maxLimit: 10_000,
  maxOffset: 10_000,
  maxDimensions: 50,
  maxMeasures: 50,
  maxPredicates: 100,
  defaultTimezone: "UTC",
} as const;

/**
 * What client contract 1 can carry of the query fields: the `clientContract`
 * column of `lib/contracts/served-capabilities`. Of the optional members,
 * `having` and a per-request `timezone` are served (REST forwards both), so a
 * generated client offers them. `timeKey`, `fill`, `segments`,
 * `calculations`, `limitBy` and `other`, `and`/`or`/`not` filter groups and
 * `inDateRange` have no slot in client contract 1, so a generated client
 * can't offer them yet; the REST registry documents them. Its grains are
 * Core's day to year, whatever the release.
 */
const CLIENT_CONTRACT_FIELDS = queryFieldsFor("clientContract", "serve");
export const CLOUD_CLIENT_CONTRACT_CAPABILITIES = Object.freeze({
  having: CLIENT_CONTRACT_FIELDS.includes("having"),
  timezone: CLIENT_CONTRACT_FIELDS.includes("timezone"),
});

/**
 * The client contract for a live release, as `hypequery generate:client
 * --cloud` reads it: every dataset the gateway serves, at the paths it serves
 * them on (each dataset's `endpoint.path`, as the registry uses).
 *
 * A contract 3 release is exported through its contract 2 view
 * (`clientContractView`), since Core's `buildClientContract` refuses contract
 * 3: client contract 1 can't describe its features.
 */
export function cloudClientContract(deployment: AnyContract): PreparedProtocolClientContract {
  return buildClientContract(clientContractView(deployment), {
    view: "build",
    profile: CLOUD_CLIENT_CONTRACT_PROFILE,
    include: (dataset) => dataset.endpoint?.path !== undefined,
    capabilities: CLOUD_CLIENT_CONTRACT_CAPABILITIES,
  });
}

/** Dataset keys the contract 2 view rebuilds or leaves out. */
const CONTRACT_3_DATASET_KEYS: ReadonlySet<string> = new Set([
  "allowedFilters",
  "segments",
  "alternateTimeFields",
  "defaults",
  "measures",
]);

/** Grains a contract 2 default may name. */
const CONTRACT_2_GRAINS: ReadonlySet<string> = new Set(["day", "week", "month", "quarter", "year"]);

/**
 * The measures contract 2 can describe: base and derived ones, but none that is
 * approximate, nor a derived measure whose inputs reach one, however many
 * derived measures down (a dangling `uses` fails contract 2's validation,
 * which would refuse the whole export).
 */
function contract2Measures(measures: readonly AnyMeasure[]): AnyMeasure[] {
  const dropped = new Set(
    measures
      .filter(
        (measure) =>
          !(isBaseMeasure(measure) || isDerivedMeasure(measure)) || isApproximateMeasure(measure),
      )
      .map((measure) => String(measure.name)),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const measure of measures)
      if (
        isDerivedMeasure(measure) &&
        !dropped.has(String(measure.name)) &&
        measure.uses.some((use) => dropped.has(String(use.measure)))
      ) {
        dropped.add(String(measure.name));
        changed = true;
      }
  }
  return measures.filter((measure) => !dropped.has(String(measure.name)));
}

/**
 * What client contract 1 can describe of a release: the release itself on
 * contract 2, and on contract 3 every dataset without what only contract 3
 * has. Segments, window, shift, nested and total measures, approximate ones
 * (and derived ones over any of these), alternate time keys and a
 * sub-day default grain are left out, and `allowedFilters` reads as
 * `filters`. Everything kept is served exactly as described, so a generated
 * client never offers a query the gateway would answer differently; it only
 * offers less. Deterministic, so a release's schema hashes stay stable, and
 * validated, so a dataset contract 2 can't express fails the export instead
 * of being described wrongly.
 */
export function clientContractView(deployment: AnyContract): ProtocolDeploymentContract {
  if (deployment.version === 2) return deployment;
  return validateProtocolDeploymentContract({
    kind: deployment.kind,
    version: 2,
    datasets: deployment.datasets.map((dataset) => {
      const { allowedFilters, defaults, measures } = dataset;
      const rest = Object.fromEntries(
        Object.entries(dataset).filter(([key]) => !CONTRACT_3_DATASET_KEYS.has(key)),
      );
      const kept = contract2Measures(measures as readonly AnyMeasure[]);
      const timeGrain =
        defaults?.timeGrain && CONTRACT_2_GRAINS.has(defaults.timeGrain)
          ? defaults.timeGrain
          : undefined;
      const contract2Defaults = {
        ...(defaults?.dimensions ? { dimensions: defaults.dimensions } : {}),
        ...(timeGrain ? { timeGrain } : {}),
      };
      return {
        ...rest,
        ...(Object.keys(contract2Defaults).length ? { defaults: contract2Defaults } : {}),
        measures: kept,
        filters: allowedFilters,
      };
    }),
  });
}
