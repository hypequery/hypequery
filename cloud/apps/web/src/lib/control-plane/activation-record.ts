import { createHash } from "node:crypto";
import type { DeploymentActivationRecord } from "@hypequery/deployment";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

const ACTIVATION_IDENTITY_DOMAIN = "hypequery:deployment-activation:v1\0";

export function prepareCloudDeploymentActivation(input: {
  target: ProtocolDeploymentReleaseTarget;
  releaseIdentity: string;
  previousRevision: string | null;
  previousReleaseIdentity: string | null;
  activatedAt: string;
}): DeploymentActivationRecord {
  const payload = JSON.stringify({
    kind: "hypequery-deployment-activation",
    version: 1,
    target: input.target,
    releaseIdentity: input.releaseIdentity,
    previousRevision: input.previousRevision,
    previousReleaseIdentity: input.previousReleaseIdentity,
    activatedAt: input.activatedAt,
  });
  return Object.freeze({
    kind: "hypequery-deployment-activation",
    version: 1,
    revision: createHash("sha256").update(ACTIVATION_IDENTITY_DOMAIN).update(payload).digest("hex"),
    ...input,
  });
}
