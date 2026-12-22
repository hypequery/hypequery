export const DEPLOYMENT_OPERATION_IN_PROGRESS = ["uploading", "validating", "activating"] as const;

/** What the `deployment_operation.status` column stores. */
export type DeploymentOperationStatus =
  (typeof DEPLOYMENT_OPERATION_IN_PROGRESS)[number] | "live" | "failed";

/**
 * What a reader shows. A stored row is only a record of the last write: an
 * in-progress row nobody has touched for a while was abandoned, and "live"
 * holds only while its release is the project's current one.
 */
export type DeploymentOperationState = DeploymentOperationStatus | "superseded";

/**
 * An in-progress operation untouched for this long was abandoned (a crash or a
 * lost request): it reads as failed, and a retry of the same release may
 * restart it. No submission holds a step this long.
 */
export const DEPLOYMENT_OPERATION_STALE_AFTER_MS = 15 * 60_000;

export const STALE_DEPLOYMENT_OPERATION_MESSAGE =
  "The deployment stopped before it finished. Run the command again.";

export function isDeploymentOperationInProgress(status: DeploymentOperationState) {
  return DEPLOYMENT_OPERATION_IN_PROGRESS.some((value) => value === status);
}

export function isStaleDeploymentOperation(
  operation: { readonly status: DeploymentOperationState; readonly updatedAt: Date | string },
  now: number = Date.now(),
) {
  return (
    isDeploymentOperationInProgress(operation.status) &&
    now - new Date(operation.updatedAt).getTime() > DEPLOYMENT_OPERATION_STALE_AFTER_MS
  );
}

/**
 * The one reading of a stored operation row, used by every view: abandoned
 * in-progress rows read as failed, and "live" only for the current release.
 */
export function deploymentOperationState(
  operation: {
    readonly releaseIdentity: string;
    readonly status: DeploymentOperationStatus;
    readonly errorMessage: string | null;
    readonly updatedAt: Date | string;
  },
  context: { readonly currentReleaseIdentity: string | null; readonly now?: number },
): { readonly status: DeploymentOperationState; readonly errorMessage: string | null } {
  if (isStaleDeploymentOperation(operation, context.now)) {
    return { status: "failed", errorMessage: STALE_DEPLOYMENT_OPERATION_MESSAGE };
  }
  if (operation.status === "live" && operation.releaseIdentity !== context.currentReleaseIdentity) {
    return { status: "superseded", errorMessage: null };
  }
  return { status: operation.status, errorMessage: operation.errorMessage };
}
