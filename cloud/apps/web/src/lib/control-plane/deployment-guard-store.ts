import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { projects } from "@/db/schema";
import { readActivationState } from "./activation-state";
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

  const activation = await readActivationState(projectId, revision);
  if (!activation) {
    throw new Error("The current deployment activation is missing.");
  }
  return { revision, ...activation, cloudAuthored };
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
