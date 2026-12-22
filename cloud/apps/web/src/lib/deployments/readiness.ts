import type { DeploymentOperationStatus } from "../control-plane/deployment-operation-status";
import {
  deploymentOperationState,
  isDeploymentOperationInProgress,
} from "../control-plane/deployment-operation-status";

export type DeploymentReadiness = ReturnType<typeof deploymentReadiness>;
export function deploymentReadiness(input: {
  stored: boolean;
  activeReleaseIdentity: string | null;
  connectionConfigured: boolean;
  executorConfigured: boolean;
  /** The project's latest stored operation row, read through `deploymentOperationState`. */
  operation: {
    releaseIdentity: string;
    status: DeploymentOperationStatus;
    errorMessage: string | null;
    updatedAt: Date | string;
  } | null;
  now?: number;
}) {
  const { now, ...rest } = input;
  const operation = input.operation
    ? deploymentOperationState(input.operation, {
        currentReleaseIdentity: input.activeReleaseIdentity,
        now,
      })
    : null;
  const deployed = input.activeReleaseIdentity !== null;
  const status = deployed
    ? !input.connectionConfigured
      ? "needs-connection"
      : !input.executorConfigured
        ? "needs-executor"
        : "published"
    : operation?.status === "failed"
      ? "failed"
      : operation && isDeploymentOperationInProgress(operation.status)
        ? "publishing"
        : input.stored
          ? "stored"
          : "waiting";
  return { ...rest, operation, deployed, status, queryVerified: false as const };
}
