import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { deploymentActivations, projects } from "@/db/schema";
import {
  assertDeploymentSubmissionGuard,
  currentDeploymentSubmissionGuard,
  type CurrentDeploymentGuardState,
} from "./deployment-guard";

export async function readCurrentDeploymentGuardState(
  projectId: string,
): Promise<CurrentDeploymentGuardState> {
  const rows = await db
    .select({ currentRevision: projects.currentRevision })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  const revision = rows[0]?.currentRevision ?? null;
  // Ownership is the project's (0020 §5): replacing a live app model needs the
  // user's agreement, as the activation itself checks.
  const cloudAuthored = await projectHasLiveCloudModel(projectId);
  if (!revision) {
    return { revision: null, releaseIdentity: null, restored: false, cloudAuthored };
  }

  const currentRows = await db
    .select({
      releaseIdentity: deploymentActivations.releaseIdentity,
      action: deploymentActivations.action,
    })
    .from(deploymentActivations)
    .where(
      and(
        eq(deploymentActivations.projectId, projectId),
        eq(deploymentActivations.revision, revision),
      ),
    )
    .limit(1);
  const releaseIdentity = currentRows[0]?.releaseIdentity;
  if (!releaseIdentity) {
    throw new Error("The current deployment activation is missing.");
  }
  return {
    revision,
    releaseIdentity,
    restored: await currentActivationIsRestore(projectId, releaseIdentity, currentRows[0]!.action),
    cloudAuthored,
  };
}

/**
 * The live activation restored an older release: a rollback, not a release
 * deployed again (CLI deploy A, B, then A is a fresh publish). Activations
 * recorded before `action` existed fall back to "the release was live before".
 */
async function currentActivationIsRestore(
  projectId: string,
  releaseIdentity: string,
  action: "publish" | "rollback" | null,
) {
  if (action !== null) return action === "rollback";
  const matchingRows = await db
    .select({ revision: deploymentActivations.revision })
    .from(deploymentActivations)
    .where(
      and(
        eq(deploymentActivations.projectId, projectId),
        eq(deploymentActivations.releaseIdentity, releaseIdentity),
      ),
    )
    .limit(2);
  return matchingRows.length > 1;
}

async function projectHasLiveCloudModel(projectId: string): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT 1 FROM project p
    JOIN deployment_activation live
      ON live.project_id = p.id AND live.revision = p.current_revision
    JOIN deployment_release live_release ON live_release.identity = live.release_identity
    WHERE p.id = ${projectId} AND live_release.source = 'chat'
    LIMIT 1
  `);
  return result.rows.length > 0;
}

export async function enforceDeploymentSubmissionGuard(input: {
  readonly projectId: string;
  readonly releaseIdentity: string;
  readonly source: "code" | "chat";
}) {
  const current = await readCurrentDeploymentGuardState(input.projectId);
  assertDeploymentSubmissionGuard(
    currentDeploymentSubmissionGuard(),
    current,
    input.releaseIdentity,
    input.source,
  );
}
