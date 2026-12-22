import { DeploymentIntakeError, type DeploymentActivationRegistry } from "@hypequery/deployment";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

const MAX_ACTIVATION_ATTEMPTS = 3;

/**
 * Accepted deployments go live immediately; concurrent deploys race for the
 * pointer and the last successful activation wins.
 */
export async function activateAcceptedRelease(
  registry: DeploymentActivationRegistry,
  target: ProtocolDeploymentReleaseTarget,
  releaseIdentity: string,
  expectedRevision?: string | null,
): Promise<void> {
  if (expectedRevision !== undefined) {
    const result = await registry.activate({
      target,
      releaseIdentity,
      expectedRevision,
    });
    if (result.status === "conflict") {
      throw new DeploymentIntakeError(
        "HQ_INTAKE_CONFLICT",
        "The live deployment changed while this deployment was uploading. Run the command again.",
      );
    }
    return;
  }
  for (let attempt = 0; attempt < MAX_ACTIVATION_ATTEMPTS; attempt++) {
    const current = await registry.current(target);
    if (current?.releaseIdentity === releaseIdentity) return;
    const result = await registry.activate({
      target,
      releaseIdentity,
      expectedRevision: current?.revision ?? null,
    });
    if (result.status !== "conflict") return;
  }
  throw new Error(
    "The deployment was stored but lost every activation attempt to concurrent activations.",
  );
}
