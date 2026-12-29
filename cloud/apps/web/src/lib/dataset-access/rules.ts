import type { AnyContract, AnyDataset } from "@/lib/contracts";

/**
 * Which datasets of a release a project's limits close, as pure rules.
 *
 * A dataset has no stable id: only its name, and the tables it reads. A limit
 * keeps both, so it follows a dataset that is renamed, or moved to another
 * table under its own name. When neither matches any more, the limit can't
 * know what its dataset became, so it closes everything that wasn't in the
 * model when it was made until an Owner or Admin sorts it out.
 */

/** A dataset as a limit remembers it: its name and the tables it reads. */
export type DatasetIdentity = {
  readonly name: string;
  readonly tables: readonly string[];
};

export type DatasetLimit = DatasetIdentity & {
  readonly id: string;
  /** Every dataset in the live release when the limit was made. */
  readonly known: readonly DatasetIdentity[];
};

/** The tables a dataset reads: its source, or every table its SQL names. */
export function datasetTables(dataset: Pick<AnyDataset, "source">): string[] {
  return typeof dataset.source === "string"
    ? [dataset.source]
    : [...new Set(dataset.source.dependencies.map(String))].sort();
}

export const datasetIdentity = (dataset: AnyDataset): DatasetIdentity => ({
  name: String(dataset.name),
  tables: datasetTables(dataset),
});

/**
 * Two names for what may be the same table. `orders` is in the connection's
 * default database, which the release doesn't say, so it may be any `x.orders`.
 */
function sameTable(left: string, right: string): boolean {
  if (left === right) return true;
  const [a, b] = [left.split("."), right.split(".")];
  return a.length !== b.length && a.at(-1) === b.at(-1);
}

const readsEvery = (tables: readonly string[], wanted: readonly string[]) =>
  wanted.length > 0 && wanted.every((table) => tables.some((read) => sameTable(read, table)));

const sameIdentity = (left: DatasetIdentity, right: DatasetIdentity) =>
  left.name === right.name &&
  left.tables.length === right.tables.length &&
  readsEvery(left.tables, right.tables);

/** What one limit closes in a release, and whether it still finds its dataset. */
export type LimitReach = {
  /** By its name, or because it reads all of the limited dataset's tables. */
  readonly matched: readonly string[];
  /** Closed only because the limit no longer finds its dataset. */
  readonly held: readonly string[];
  readonly lost: boolean;
};

export function limitReach(
  contract: Pick<AnyContract, "datasets">,
  limit: DatasetLimit,
): LimitReach {
  const datasets = contract.datasets.map((dataset) => datasetIdentity(dataset as AnyDataset));
  const isKnown = (dataset: DatasetIdentity) =>
    limit.known.some((known) => sameIdentity(known, dataset));
  const matched = datasets.filter(
    (dataset) => dataset.name === limit.name || readsEvery(dataset.tables, limit.tables),
  );
  // A dataset that was already there beside the limited one can't be what it became.
  const found = matched.some((dataset) => dataset.name === limit.name || !isKnown(dataset));
  const matchedNames = matched.map((dataset) => dataset.name);
  return {
    matched: matchedNames,
    held: found
      ? []
      : datasets
          .filter((dataset) => !isKnown(dataset) && !matchedNames.includes(dataset.name))
          .map((dataset) => dataset.name),
    lost: !found,
  };
}

/**
 * Every dataset the limits close: a dataset under several needs all of them
 * open. The names the limits were made for are always among them, in the release
 * or not, so what was asked or saved before a rename stays closed.
 */
export function closedDatasets(
  contract: Pick<AnyContract, "datasets">,
  limits: readonly DatasetLimit[],
): ReadonlySet<string> {
  return new Set(
    limits.flatMap((limit) => {
      const { matched, held } = limitReach(contract, limit);
      return [limit.name, ...matched, ...held];
    }),
  );
}
