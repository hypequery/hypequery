import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { deploymentActivations } from "@/db/schema";

export interface ActivationState {
  readonly releaseIdentity: string;
  /** This activation restored an older release: a rollback, not a release deployed again. */
  readonly restored: boolean;
}

/**
 * One activation of a project, and whether it was a restore. The recorded
 * action decides: publishing A, B, then A is a fresh publish. Activations
 * recorded before `action` existed fall back to "the release was live before".
 */
export async function readActivationState(
  projectId: string,
  revision: string,
): Promise<ActivationState | null> {
  const [activation] = await db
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
  if (!activation) return null;
  const { releaseIdentity, action } = activation;
  if (action !== null) return { releaseIdentity, restored: action === "rollback" };

  const matching = await db
    .select({ revision: deploymentActivations.revision })
    .from(deploymentActivations)
    .where(
      and(
        eq(deploymentActivations.projectId, projectId),
        eq(deploymentActivations.releaseIdentity, releaseIdentity),
      ),
    )
    .limit(2);
  return { releaseIdentity, restored: matching.length > 1 };
}
