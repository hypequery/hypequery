import { and, count, eq, inArray, isNull, max, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  deploymentOperations,
  deploymentReleases,
} from "@/db/schema";
import { latestDeploymentOperation } from "@/lib/deployments/latest-operation";
import {
  DEPLOYMENT_OPERATION_IN_PROGRESS,
  DEPLOYMENT_OPERATION_STALE_AFTER_MS,
  deploymentOperationState,
  type DeploymentOperationState,
} from "@/lib/control-plane/deployment-operation-status";

type Stamp = Date | string | null | undefined;

type LiveStatusProject = { readonly id: string; readonly currentRevision: string | null };

/** What the live deployment views (Data model, Releases) render from, read cheaply. */
export type DeploymentLiveStatusInputs = {
  readonly activeReleaseIdentity: string | null;
  readonly latestOperation: Awaited<ReturnType<typeof latestDeploymentOperation>>;
  readonly operations: {
    readonly count: number;
    readonly updatedAt: Stamp;
    readonly inProgressUpdatedAt: Stamp;
  };
  readonly releases: { readonly count: number; readonly createdAt: Stamp };
  readonly drafts: { readonly count: number; readonly updatedAt: Stamp };
};

export type DeploymentLiveStatus = {
  /** Changes whenever anything those views show could have changed. Opaque. */
  readonly token: string;
  readonly revision: string | null;
  readonly activeReleaseIdentity: string | null;
  readonly latestOperation: {
    readonly releaseIdentity: string;
    readonly status: DeploymentOperationState;
    readonly updatedAt: string;
  } | null;
  /** Same reading as the views' own `hasOperationInProgress`. */
  readonly inProgress: boolean;
};

/**
 * A handful of single-project aggregates and key lookups: far cheaper than
 * re-rendering the page (and its layout) to find out nothing changed.
 */
export async function readDeploymentLiveStatusInputs(
  project: LiveStatusProject,
): Promise<DeploymentLiveStatusInputs> {
  const [active, [operations], latestOperation, [releases], [drafts]] = await Promise.all([
    project.currentRevision
      ? db
          .select({ releaseIdentity: deploymentActivations.releaseIdentity })
          .from(deploymentActivations)
          .where(
            and(
              eq(deploymentActivations.projectId, project.id),
              eq(deploymentActivations.revision, project.currentRevision),
            ),
          )
          .limit(1)
      : [],
    db
      .select({
        count: count(),
        updatedAt: max(deploymentOperations.updatedAt),
        inProgressUpdatedAt: sql<Stamp>`max(${deploymentOperations.updatedAt}) filter (where ${inArray(
          deploymentOperations.status,
          [...DEPLOYMENT_OPERATION_IN_PROGRESS],
        )})`,
      })
      .from(deploymentOperations)
      .where(eq(deploymentOperations.projectId, project.id)),
    latestDeploymentOperation(project.id),
    db
      .select({ count: count(), createdAt: max(deploymentReleases.createdAt) })
      .from(deploymentReleases)
      .where(eq(deploymentReleases.projectId, project.id)),
    db
      .select({ count: count(), updatedAt: max(deploymentDrafts.updatedAt) })
      .from(deploymentDrafts)
      .where(and(eq(deploymentDrafts.projectId, project.id), isNull(deploymentDrafts.archivedAt))),
  ]);
  return {
    activeReleaseIdentity: active[0]?.releaseIdentity ?? null,
    latestOperation,
    operations: operations ?? { count: 0, updatedAt: null, inProgressUpdatedAt: null },
    releases: releases ?? { count: 0, createdAt: null },
    drafts: drafts ?? { count: 0, updatedAt: null },
  };
}

const ms = (stamp: Stamp) => (stamp == null ? null : new Date(stamp).getTime());

export function deploymentLiveStatus(
  project: LiveStatusProject,
  inputs: DeploymentLiveStatusInputs,
  now: number = Date.now(),
): DeploymentLiveStatus {
  const latest = inputs.latestOperation;
  const latestOperation = latest
    ? {
        releaseIdentity: latest.releaseIdentity,
        status: deploymentOperationState(latest, {
          currentReleaseIdentity: inputs.activeReleaseIdentity,
          now,
        }).status,
        updatedAt: new Date(latest.updatedAt).toISOString(),
      }
    : null;
  // Any in-progress row still being touched; an abandoned one reads as failed,
  // so this flips (and the token with it) when the last one goes stale.
  const inProgressAt = ms(inputs.operations.inProgressUpdatedAt);
  const inProgress =
    inProgressAt !== null && now - inProgressAt <= DEPLOYMENT_OPERATION_STALE_AFTER_MS;
  const token = [
    project.id,
    project.currentRevision ?? "-",
    inputs.activeReleaseIdentity ?? "-",
    latestOperation
      ? `${latestOperation.releaseIdentity}:${latestOperation.status}:${ms(latestOperation.updatedAt)}`
      : "-",
    inProgress ? "busy" : "idle",
    `o${inputs.operations.count}:${ms(inputs.operations.updatedAt) ?? "-"}`,
    `r${inputs.releases.count}:${ms(inputs.releases.createdAt) ?? "-"}`,
    `d${inputs.drafts.count}:${ms(inputs.drafts.updatedAt) ?? "-"}`,
  ].join("|");
  return {
    token,
    revision: project.currentRevision,
    activeReleaseIdentity: inputs.activeReleaseIdentity,
    latestOperation,
    inProgress,
  };
}
