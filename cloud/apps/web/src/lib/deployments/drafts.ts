import { cache } from "react";
import { and, asc, desc, eq, isNull, isNotNull, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentBundles,
  deploymentDrafts,
  deploymentReleases,
  projects,
  semanticDrafts,
} from "@/db/schema";
import { draftStagingUrl } from "@/lib/control-plane/drafts";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import {
  coarseDraftStatus,
  draftStatus,
  hasWorkingChanges,
  isDraftBehind,
  type DraftStatus,
} from "./draft-status";

export type DraftSummary = {
  readonly archivedAt?: string | null;
  readonly id: string;
  readonly name: string;
  readonly source: "code" | "chat";
  readonly latestReleaseIdentity: string | null;
  readonly updatedAt: string;
  /** See `draftStatus`: accounts for archiving, a stale base and unpublished working changes. */
  readonly state: DraftStatus;
  /** `state` folded to live / ready / unsaved for older readers (`coarseDraftStatus`). */
  readonly status: "live" | "ready" | "unsaved";
  readonly stagingUrl: string;
  /** The project's current activation revision, the promote guard. */
  readonly currentRevision: string | null;
  readonly baseRevision: string | null;
  /** Production serves this draft's saved release (it may still hold unpublished changes). */
  readonly releaseIsLive: boolean;
  /** The release was activated before, so promoting it restores an old one. */
  readonly wasActive: boolean;
  readonly stale: boolean;
  readonly createdByUserId: string;
};

function states(state: DraftStatus) {
  return { state, status: coarseDraftStatus(state) };
}

export const listProjectDrafts = cache(
  async (projectId: string, archived = false): Promise<DraftSummary[]> => {
    const rows = await db
      .select({
        id: deploymentDrafts.id,
        archivedAt: deploymentDrafts.archivedAt,
        name: deploymentDrafts.name,
        createdByUserId: deploymentDrafts.createdByUserId,
        baseRevision: deploymentDrafts.baseRevision,
        source: deploymentDrafts.source,
        latestReleaseIdentity: deploymentDrafts.latestReleaseIdentity,
        updatedAt: deploymentDrafts.updatedAt,
        project: projects.protocolName,
        currentRevision: projects.currentRevision,
        currentReleaseIdentity: deploymentActivations.releaseIdentity,
        workingContract: semanticDrafts.contract,
        workingBusinessProfile: semanticDrafts.businessProfile,
        workingArchivedAt: semanticDrafts.archivedAt,
        savedContractIdentity: sql<
          string | null
        >`${deploymentBundles.manifest} -> 'deployment' ->> 'identity'`,
        // The manifest names the business context's identity: no bundle file read per row.
        savedContextIdentity: sql<
          string | null
        >`${deploymentBundles.manifest} -> 'businessContext' ->> 'identity'`,
        wasActive: sql<boolean>`exists (
        select 1 from ${deploymentActivations} a
        where a.project_id = ${deploymentDrafts.projectId}
          and a.release_identity = ${deploymentDrafts.latestReleaseIdentity}
      )`,
      })
      .from(deploymentDrafts)
      .innerJoin(projects, eq(projects.id, deploymentDrafts.projectId))
      .leftJoin(
        deploymentActivations,
        and(
          eq(deploymentActivations.projectId, projects.id),
          eq(deploymentActivations.revision, projects.currentRevision),
        ),
      )
      .leftJoin(
        semanticDrafts,
        and(
          eq(semanticDrafts.deploymentDraftId, deploymentDrafts.id),
          eq(semanticDrafts.projectId, deploymentDrafts.projectId),
        ),
      )
      .leftJoin(
        deploymentReleases,
        and(
          eq(deploymentReleases.identity, deploymentDrafts.latestReleaseIdentity),
          eq(deploymentReleases.projectId, deploymentDrafts.projectId),
        ),
      )
      .leftJoin(
        deploymentBundles,
        eq(deploymentBundles.identity, deploymentReleases.bundleIdentity),
      )
      .where(
        and(
          eq(deploymentDrafts.projectId, projectId),
          archived ? isNotNull(deploymentDrafts.archivedAt) : isNull(deploymentDrafts.archivedAt),
        ),
      )
      .orderBy(desc(deploymentDrafts.updatedAt), asc(deploymentDrafts.name));

    return rows.map((row) => ({
      id: row.id,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      name: row.name,
      source: row.source,
      latestReleaseIdentity: row.latestReleaseIdentity,
      updatedAt: row.updatedAt.toISOString(),
      ...states(
        draftStatus({
          archived: Boolean(row.archivedAt || row.workingArchivedAt),
          latestReleaseIdentity: row.latestReleaseIdentity,
          currentReleaseIdentity: row.currentReleaseIdentity,
          baseRevision: row.baseRevision,
          currentRevision: row.currentRevision,
          workingChanges: hasWorkingChanges(
            row.workingContract
              ? {
                  contract: withEndpointPaths(row.workingContract),
                  businessProfile: row.workingBusinessProfile,
                }
              : null,
            {
              contractIdentity: row.savedContractIdentity,
              contextIdentity: row.savedContextIdentity,
            },
          ),
        }),
      ),
      stagingUrl: draftStagingUrl(row.project, row.id),
      currentRevision: row.currentRevision,
      baseRevision: row.baseRevision,
      releaseIsLive:
        row.latestReleaseIdentity !== null &&
        row.latestReleaseIdentity === row.currentReleaseIdentity,
      wasActive: row.wasActive,
      stale: isDraftBehind(row.baseRevision, row.currentRevision),
      createdByUserId: row.createdByUserId,
    }));
  },
);
