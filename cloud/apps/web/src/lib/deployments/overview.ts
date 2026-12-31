import type { DeploymentActivationRecord } from "@hypequery/deployment";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentBundles,
  deploymentOperations,
  deploymentReleases,
  deploymentVersions,
} from "@/db/schema";
import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import { closedDatasets } from "@/lib/dataset-access/rules";
import { postgresDeploymentActivationRegistry } from "@/lib/control-plane/postgres";
import {
  deploymentOperationState,
  type DeploymentOperationState,
} from "@/lib/control-plane/deployment-operation-status";
import { toPlainJson } from "@/lib/plain-json";

/** The Published version a release was first made live as; null for releases never published. */
export type DeploymentReleaseVersion = {
  readonly number: number;
  readonly label: string;
  readonly draftName: string | null;
};

export type DeploymentReleaseSummary = {
  readonly releaseIdentity: string;
  readonly version: DeploymentReleaseVersion | null;
  readonly bundleIdentity: string;
  readonly createdAt: string;
  /** Where the release was authored; null for an operation that stored no release. */
  readonly source: "code" | "chat" | null;
  readonly datasetNames: readonly string[];
  readonly wasActive: boolean;
  readonly hasRelease: boolean;
  /** Derived by `deploymentOperationState`: never a stale in-progress row, "live" only while current. */
  readonly operationStatus: DeploymentOperationState | null;
  readonly operationError: string | null;
  readonly operationAttempt: number | null;
  readonly operationUpdatedAt: string | null;
};

export type DeploymentOverview = {
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly current: DeploymentActivationRecord | null;
  readonly releases: readonly DeploymentReleaseSummary[];
  readonly activations: readonly DeploymentActivationRecord[];
  readonly hasOlderActivations: boolean;
};

/**
 * Releases of a project that belong in production views. A release saved
 * to a draft stays hidden until it has been activated, whether by promote or by
 * a plain deploy of identical content.
 */
export function visibleReleaseInProject(projectId: string) {
  return and(
    eq(deploymentReleases.projectId, projectId),
    or(
      isNull(deploymentReleases.draftId),
      // Raw SQL: a drizzle subquery drops the outer table's qualifier.
      sql`exists (
        select 1 from ${deploymentActivations} a
        where a.project_id = ${deploymentReleases.projectId}
          and a.release_identity = ${deploymentReleases.identity}
      )`,
    ),
  );
}

export async function hasDeploymentRelease(projectId: string) {
  const releases = await db
    .select({ identity: deploymentReleases.identity })
    .from(deploymentReleases)
    .where(visibleReleaseInProject(projectId))
    .limit(1);
  return releases.length > 0;
}

export async function getDeploymentOverview(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
  /** Whose view it is: a release lists only the datasets open to them. */
  viewer: { readonly userId: string },
): Promise<DeploymentOverview> {
  const [releaseRows, operationRows, current, activationHistory, versionRows] = await Promise.all([
    db
      .select({
        releaseIdentity: deploymentReleases.identity,
        bundleIdentity: deploymentReleases.bundleIdentity,
        createdAt: deploymentReleases.createdAt,
        source: deploymentReleases.source,
        contract: deploymentBundles.contract,
      })
      .from(deploymentReleases)
      .innerJoin(
        deploymentBundles,
        eq(deploymentBundles.identity, deploymentReleases.bundleIdentity),
      )
      .where(visibleReleaseInProject(projectId))
      .orderBy(desc(deploymentReleases.createdAt)),
    db
      .select()
      .from(deploymentOperations)
      .where(eq(deploymentOperations.projectId, projectId))
      .orderBy(desc(deploymentOperations.startedAt)),
    postgresDeploymentActivationRegistry.current(target),
    postgresDeploymentActivationRegistry.history(target),
    db
      .select({
        number: deploymentVersions.number,
        releaseIdentity: deploymentVersions.releaseIdentity,
        draftName: deploymentVersions.draftName,
      })
      .from(deploymentVersions)
      .where(eq(deploymentVersions.projectId, projectId)),
  ]);

  // A release published more than once keeps its newest version number.
  const versionsByRelease = new Map<string, DeploymentReleaseVersion>();
  for (const row of versionRows) {
    const known = versionsByRelease.get(row.releaseIdentity);
    if (!known || row.number > known.number)
      versionsByRelease.set(row.releaseIdentity, {
        number: row.number,
        label: `v${row.number}`,
        draftName: row.draftName,
      });
  }

  const limits = await limitsAgainst(projectId, viewer.userId);
  const activeReleaseIdentities = new Set(
    activationHistory.map((activation) => activation.releaseIdentity),
  );
  const recentActivations = activationHistory.slice(-20);
  const operationsByRelease = new Map(
    operationRows.map((operation) => [operation.releaseIdentity, operation]),
  );
  const now = Date.now();
  const stateOf = (operation: (typeof operationRows)[number]) =>
    deploymentOperationState(operation, {
      currentReleaseIdentity: current?.releaseIdentity ?? null,
      now,
    });
  const releases: DeploymentReleaseSummary[] = releaseRows.map((release) => {
    const operation = operationsByRelease.get(release.releaseIdentity);
    const state = operation ? stateOf(operation) : null;
    operationsByRelease.delete(release.releaseIdentity);
    const closed = closedDatasets(release.contract, limits);
    return {
      releaseIdentity: release.releaseIdentity,
      version: versionsByRelease.get(release.releaseIdentity) ?? null,
      bundleIdentity: release.bundleIdentity,
      createdAt: (operation?.startedAt ?? release.createdAt).toISOString(),
      source: release.source,
      datasetNames: Object.freeze(
        release.contract.datasets
          .map((dataset) => dataset.name)
          .filter((name) => !closed.has(String(name))),
      ),
      wasActive: activeReleaseIdentities.has(release.releaseIdentity),
      hasRelease: true,
      operationStatus: state?.status ?? null,
      // An error can name a dataset.
      operationError: limits.length ? null : (state?.errorMessage ?? null),
      operationAttempt: operation?.attempt ?? null,
      operationUpdatedAt: operation?.updatedAt.toISOString() ?? null,
    };
  });
  for (const operation of operationsByRelease.values()) {
    const state = stateOf(operation);
    releases.push({
      releaseIdentity: operation.releaseIdentity,
      version: null,
      bundleIdentity: operation.bundleIdentity,
      createdAt: operation.startedAt.toISOString(),
      source: null,
      datasetNames: Object.freeze([]),
      wasActive: false,
      hasRelease: false,
      operationStatus: state.status,
      operationError: limits.length ? null : state.errorMessage,
      operationAttempt: operation.attempt,
      operationUpdatedAt: operation.updatedAt.toISOString(),
    });
  }
  releases.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));

  return Object.freeze({
    target: Object.freeze({ ...target }),
    current: current ? toPlainJson(current) : null,
    releases: Object.freeze(releases.map((release) => Object.freeze(release))),
    activations: Object.freeze([...recentActivations].reverse().map(toPlainJson)),
    hasOlderActivations: activationHistory.length > recentActivations.length,
  });
}
