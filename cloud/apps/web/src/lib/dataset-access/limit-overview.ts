import type { AnyContract } from "@/lib/contracts";
import type { ManagedLimit } from "./limit-store";
import { limitReach } from "./rules";

/** What Settings › Dataset access shows: each limit against the live version. */

type LimitSummary = Pick<ManagedLimit, "id" | "name" | "groups">;

export type DatasetAccessRow = {
  readonly dataset: string;
  /** The limit made for this dataset. */
  readonly limit?: LimitSummary;
  /** Limits on other datasets that close this one: it reads all of the same tables. */
  readonly sharesTablesWith: readonly string[];
  /** Limits that lost their dataset, and keep this newer one closed until someone decides. */
  readonly heldFor: readonly string[];
};

/** A limit whose dataset isn't in the live version under its name. */
export type MissingLimit = LimitSummary & {
  /** Datasets it closes because they read all of the same tables. */
  readonly closes: readonly string[];
  /** It can't tell what its dataset became, so it also keeps `held` closed. */
  readonly lost: boolean;
  readonly held: readonly string[];
};

export type DatasetAccessOverview = {
  readonly rows: readonly DatasetAccessRow[];
  readonly missing: readonly MissingLimit[];
};

const summary = ({ id, name, groups }: ManagedLimit): LimitSummary => ({ id, name, groups });

export function datasetAccessOverview(
  live: Pick<AnyContract, "datasets"> | undefined,
  limits: readonly ManagedLimit[],
): DatasetAccessOverview {
  const release = live ?? { datasets: [] };
  const names = release.datasets.map((dataset) => String(dataset.name)).sort();
  const reaches = limits.map((limit) => ({ limit, reach: limitReach(release, limit) }));
  return {
    rows: names.map((dataset) => {
      const own = limits.find((limit) => limit.name === dataset);
      const others = reaches.filter(({ limit }) => limit !== own);
      return {
        dataset,
        ...(own ? { limit: summary(own) } : {}),
        sharesTablesWith: others
          .filter(({ reach }) => reach.matched.includes(dataset))
          .map(({ limit }) => limit.name),
        heldFor: others
          .filter(({ reach }) => reach.held.includes(dataset))
          .map(({ limit }) => limit.name),
      };
    }),
    missing: reaches
      .filter(({ limit }) => !names.includes(limit.name))
      .map(({ limit, reach }) => ({
        ...summary(limit),
        closes: reach.matched,
        lost: reach.lost,
        held: reach.held,
      })),
  };
}
