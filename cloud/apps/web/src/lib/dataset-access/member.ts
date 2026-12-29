import type { ProtocolFieldVisibility } from "@hypequery/protocol";
import type { AnyContract } from "@/lib/contracts";
import { limitsAgainst } from "./limits-against";
import { closedDatasets } from "./rules";

export { NEEDS_EVERY_DATASET, NEEDS_EVERY_DATASET_TO_PUBLISH } from "./copy";
import { openDatasetVisibility, withoutDatasets } from "./narrow";

/**
 * Which datasets a member may use, decided here and nowhere else. Their role,
 * groups and the project's limits are read as they are now, on every request;
 * the plan is never asked, so a limit holds with no licence and after one ends.
 *
 * `DatasetAccess` is what a query is run with: `semanticEnvelope`, which every
 * query passes on its way to the executor, can't be called without one.
 */
export type DatasetAccess = {
  /** Datasets this member may not use, by name. */
  readonly closed: ReadonlySet<string>;
  /** What the data plane enforces, joins included. Absent when nothing is closed. */
  readonly visibility?: ProtocolFieldVisibility;
};

const NOTHING_CLOSED: DatasetAccess = Object.freeze({ closed: new Set<string>() });

/**
 * For callers that aren't organisation members: API keys, and customers'
 * users through embedded chat or their own sign-in. Dataset limits are about
 * members; these have rules of their own.
 */
export const NOT_A_MEMBER: DatasetAccess = NOTHING_CLOSED;

/** What a member may use of one release, Published or a draft's. */
export async function memberDatasetAccess(
  member: { readonly projectId: string; readonly userId: string },
  deployment: AnyContract,
): Promise<DatasetAccess> {
  const limits = await limitsAgainst(member.projectId, member.userId);
  if (limits.length === 0) return NOTHING_CLOSED;
  // A limit whose dataset was left out would look lost, and hold others closed for it.
  if (narrowed.has(deployment)) throw new Error("Dataset limits are checked on a whole release.");
  const closed = closedDatasets(deployment, limits);
  return closed.size === 0
    ? NOTHING_CLOSED
    : { closed, visibility: openDatasetVisibility(deployment, closed) };
}

/**
 * Whether every dataset in the project is open to this member. What shows the
 * model whole, or data that isn't tied to one dataset (drafts and their
 * samples, an old release, other members' questions), asks for this instead of
 * narrowing. So does changing what the project publishes: a new model could
 * read a limited dataset's data another way.
 */
export async function seesEveryDataset(projectId: string, userId: string): Promise<boolean> {
  return (await limitsAgainst(projectId, userId)).length === 0;
}

type Release = { readonly deployment: AnyContract; readonly businessContext?: unknown };

/** A release as one member may see it. */
export type Narrowed<Whole extends Release> = Whole & {
  /** Set when something was left out. The organisation's notes went too: they are prose about any dataset. */
  readonly limitedForMember?: true;
};

/** Contracts `narrowedFor` made, so none is taken for a whole release. */
const narrowed = new WeakSet<AnyContract>();

export function narrowedFor<Whole extends Release>(
  active: Whole,
  access: DatasetAccess,
): Narrowed<Whole> {
  if (access.closed.size === 0) return active;
  const deployment = withoutDatasets(active.deployment, access.closed);
  narrowed.add(deployment);
  return {
    ...active,
    businessContext: undefined,
    deployment,
    limitedForMember: true,
  } as unknown as Narrowed<Whole>;
}

/** The release narrowed to the member: what every screen, list and prompt reads. */
export async function memberContract<Whole extends Release>(
  member: { readonly projectId: string; readonly userId: string },
  active: Whole | undefined,
): Promise<Narrowed<Whole> | undefined> {
  return active && narrowedFor(active, await memberDatasetAccess(member, active.deployment));
}
