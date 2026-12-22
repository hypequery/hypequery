import { cache } from "react";
import { LOWERCASE_UUID, SHA256_HEX } from "@/lib/id-patterns";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { AnyDataset } from "@/lib/contracts";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  deploymentBundles,
  deploymentDrafts,
  deploymentOperations,
  deploymentReleases,
  projects,
} from "@/db/schema";
import {
  postgresDeploymentActivationRegistry,
  readVerifiedStoredDeploymentRelease,
} from "@/lib/control-plane/postgres";
import {
  deploymentOperationState,
  isDeploymentOperationInProgress,
} from "@/lib/control-plane/deployment-operation-status";
import { visibleReleaseInProject } from "@/lib/deployments/overview";
import { isDraftBehind } from "@/lib/deployments/draft-status";
import { sourceSnapshotFromBundle, type DeploymentSourceSnapshot } from "@/lib/datasets/source";

const UNVERIFIED_LIVE = "The active deployment release could not be verified.";

export type DatasetDraft = {
  readonly id: string;
  readonly name: string;
  readonly stale: boolean;
};

export type DatasetReleaseOption = {
  readonly draft?: DatasetDraft;
  readonly releaseIdentity: string;
  readonly createdAt: string;
  readonly wasActive: boolean;
  readonly isLive: boolean;
  /** Where the release was authored: a CLI deploy or the app AI chat. */
  readonly releaseSource: "code" | "chat";
  readonly revision: {
    readonly commit: string;
    readonly branch?: string;
    readonly dirty: boolean;
  } | null;
};

export type DatasetWorkspace = {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly activeReleaseIdentity: string | null;
  readonly activeRevision: string | null;
  readonly viewing: {
    readonly draft?: DatasetDraft;
    readonly releaseIdentity: string;
    readonly isLive: boolean;
    readonly wasActive: boolean;
    readonly datasetNames: readonly string[];
    /** The validated contract rendered by the Data Model table. */
    readonly datasets: readonly AnyDataset[];
    readonly source: DeploymentSourceSnapshot | null;
    readonly releaseSource: "code" | "chat";
  } | null;
  readonly releases: readonly DatasetReleaseOption[];
  readonly requestedReleaseNotFound: boolean;
  readonly hasOperationInProgress: boolean;
  readonly activeOperationUpdatedAt: string | null;
  readonly activeOperationIsLive: boolean;
};

type SourceRevision = {
  readonly commit: string;
  readonly branch?: string;
  readonly dirty: boolean;
} | null;

type StoredRelease = NonNullable<Awaited<ReturnType<typeof readVerifiedStoredDeploymentRelease>>>;

/** A release's stored bundle, verified; the live one must verify. */
async function verifiedRelease(option: DatasetReleaseOption | null) {
  const stored = option
    ? await readVerifiedStoredDeploymentRelease(option.releaseIdentity)
    : undefined;
  if (!stored && option?.isLive) throw new Error(UNVERIFIED_LIVE);
  return stored;
}

/** What the Data Model shows for the release `option` names, from its verified bundle. */
function viewingOf(
  option: DatasetReleaseOption,
  stored: StoredRelease,
): NonNullable<DatasetWorkspace["viewing"]> {
  return Object.freeze({
    releaseIdentity: option.releaseIdentity,
    ...(option.draft ? { draft: option.draft } : {}),
    isLive: option.isLive,
    wasActive: option.wasActive,
    datasetNames: Object.freeze(stored.bundle.contract.datasets.map((dataset) => dataset.name)),
    datasets: stored.bundle.contract.datasets,
    source: sourceSnapshotFromBundle(stored.bundle),
    releaseSource: option.releaseSource,
  });
}

export async function getDatasetInventory(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  requestedRelease?: string,
): Promise<DatasetWorkspace> {
  const [releaseRows, operationRows, activation, activationHistory] = await Promise.all([
    db
      .select({
        releaseIdentity: deploymentReleases.identity,
        createdAt: deploymentReleases.createdAt,
        releaseSource: deploymentReleases.source,
        draftId: deploymentDrafts.id,
        draftName: deploymentDrafts.name,
        draftBaseRevision: deploymentDrafts.baseRevision,
        revision: sql<SourceRevision>`${deploymentBundles.manifest} -> 'source' -> 'revision'`,
      })
      .from(deploymentReleases)
      .innerJoin(
        deploymentBundles,
        eq(deploymentBundles.identity, deploymentReleases.bundleIdentity),
      )
      .leftJoin(
        deploymentDrafts,
        and(
          eq(deploymentDrafts.id, deploymentReleases.draftId),
          eq(deploymentDrafts.latestReleaseIdentity, deploymentReleases.identity),
          eq(deploymentDrafts.projectId, projectId),
        ),
      )
      .where(
        or(
          visibleReleaseInProject(projectId),
          and(
            eq(deploymentReleases.projectId, projectId),
            eq(deploymentDrafts.latestReleaseIdentity, deploymentReleases.identity),
          ),
        ),
      )
      .orderBy(desc(deploymentReleases.createdAt)),
    db
      .select({
        releaseIdentity: deploymentOperations.releaseIdentity,
        status: deploymentOperations.status,
        errorMessage: deploymentOperations.errorMessage,
        startedAt: deploymentOperations.startedAt,
        updatedAt: deploymentOperations.updatedAt,
      })
      .from(deploymentOperations)
      .where(eq(deploymentOperations.projectId, projectId)),
    postgresDeploymentActivationRegistry.current(target),
    postgresDeploymentActivationRegistry.history(target),
  ]);

  const activeReleaseIdentity = activation?.releaseIdentity ?? null;
  const previouslyActive = new Set(activationHistory.map((record) => record.releaseIdentity));
  const operationsByRelease = new Map(
    operationRows.map((operation) => [operation.releaseIdentity, operation]),
  );
  const activeOperation = activeReleaseIdentity
    ? operationsByRelease.get(activeReleaseIdentity)
    : undefined;
  const now = Date.now();
  const stateOf = (operation: (typeof operationRows)[number]) =>
    deploymentOperationState(operation, { currentReleaseIdentity: activeReleaseIdentity, now });
  const releases = releaseRows
    .map((release): DatasetReleaseOption => {
      const operation = operationsByRelease.get(release.releaseIdentity);
      return Object.freeze({
        releaseIdentity: release.releaseIdentity,
        ...(release.draftId && release.draftName
          ? {
              draft: Object.freeze({
                id: release.draftId,
                name: release.draftName,
                stale: isDraftBehind(release.draftBaseRevision, activation?.revision ?? null),
              }),
            }
          : {}),
        createdAt: (operation?.startedAt ?? release.createdAt).toISOString(),
        wasActive: previouslyActive.has(release.releaseIdentity),
        isLive: release.releaseIdentity === activeReleaseIdentity,
        releaseSource: release.releaseSource,
        revision: release.revision
          ? Object.freeze({
              commit: release.revision.commit,
              dirty: release.revision.dirty,
              ...(release.revision.branch ? { branch: release.revision.branch } : {}),
            })
          : null,
      });
    })
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  const hasRequestedRelease = requestedRelease !== undefined && requestedRelease.length > 0;
  const requestedOption =
    hasRequestedRelease && SHA256_HEX.test(requestedRelease)
      ? (releases.find((release) => release.releaseIdentity === requestedRelease) ?? null)
      : null;
  let requestedReleaseNotFound = hasRequestedRelease && !requestedOption;
  const liveOption = activeReleaseIdentity
    ? (releases.find((release) => release.releaseIdentity === activeReleaseIdentity) ?? null)
    : null;
  if (activeReleaseIdentity && !liveOption) {
    throw new Error(UNVERIFIED_LIVE);
  }
  let viewingOption = requestedOption ?? liveOption ?? releases[0] ?? null;
  let stored = await verifiedRelease(viewingOption);

  if (!stored && viewingOption) {
    requestedReleaseNotFound = hasRequestedRelease;
    const unavailableIdentity = viewingOption.releaseIdentity;
    viewingOption =
      liveOption ??
      releases.find((release) => release.releaseIdentity !== unavailableIdentity) ??
      null;
    stored = await verifiedRelease(viewingOption);
  }

  return Object.freeze({
    target: Object.freeze({ ...target }),
    activeReleaseIdentity,
    activeRevision: activation?.revision ?? null,
    viewing: viewingOption && stored ? viewingOf(viewingOption, stored) : null,
    releases: Object.freeze(releases),
    requestedReleaseNotFound,
    hasOperationInProgress: operationRows.some((operation) =>
      isDeploymentOperationInProgress(stateOf(operation).status),
    ),
    activeOperationUpdatedAt: activeReleaseIdentity
      ? (activeOperation?.updatedAt.toISOString() ?? null)
      : null,
    activeOperationIsLive: activeOperation ? stateOf(activeOperation).status === "live" : false,
  });
}

/** The shell resolves named selection against its own project before rendering. */
const readWorkspaceDraft = cache(async (projectId: string, project: string, draftId: string) => {
  if (!LOWERCASE_UUID.test(draftId)) return undefined;
  return (
    await db
      .select({ draft: deploymentDrafts })
      .from(deploymentDrafts)
      .innerJoin(projects, eq(projects.id, deploymentDrafts.projectId))
      .where(
        and(
          eq(deploymentDrafts.id, draftId),
          isNull(deploymentDrafts.archivedAt),
          eq(deploymentDrafts.projectId, projectId),
          eq(projects.protocolName, project),
        ),
      )
      .limit(1)
  )[0]?.draft;
});
export function getWorkspaceDraft(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  draftId: string,
) {
  return readWorkspaceDraft(projectId, target.project, draftId);
}
/** Saved drafts share the read-only Data Model viewer. */
export async function getDraftDatasetInventory(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  draftId: string,
) {
  const draft = await getWorkspaceDraft(projectId, target, draftId);
  if (!draft?.latestReleaseIdentity) return undefined;
  const [stored, releases] = await Promise.all([
    readVerifiedStoredDeploymentRelease(draft.latestReleaseIdentity),
    db
      .select()
      .from(deploymentReleases)
      .where(
        and(
          eq(deploymentReleases.identity, draft.latestReleaseIdentity),
          eq(deploymentReleases.projectId, projectId),
        ),
      )
      .limit(1),
  ]);
  // The release row is scoped to the project; a pre-track-X release keeps its
  // own environment token, so only the protocol project is compared.
  if (!stored || stored.release.target.project !== target.project) return undefined;
  const release = releases[0];
  if (!release) return undefined;
  const published = await getDatasetInventory(projectId, target);
  const draftContext: DatasetDraft = {
    id: draft.id,
    name: draft.name,
    stale: isDraftBehind(draft.baseRevision, published.activeRevision),
  };
  const option: DatasetReleaseOption = {
    draft: draftContext,
    releaseIdentity: release.identity,
    createdAt: release.createdAt.toISOString(),
    wasActive: false,
    isLive: release.identity === published.activeReleaseIdentity,
    releaseSource: draft.source,
    revision: null,
  };
  return {
    name: draft.name,
    source: draft.source,
    workspace: {
      ...published,
      requestedReleaseNotFound: false,
      releases: published.releases.some((r) => r.releaseIdentity === release.identity)
        ? published.releases
        : [option, ...published.releases],
      viewing: viewingOf(option, stored),
    } satisfies DatasetWorkspace,
  };
}
