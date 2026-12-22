import { AsyncLocalStorage } from "node:async_hooks";

import { DeploymentIntakeError } from "@hypequery/deployment";
import { SHA256_HEX } from "@/lib/id-patterns";

export type DeploymentSubmissionGuard = {
  readonly expectedRevision: string | null | undefined;
  readonly replaceRestored: boolean;
  /**
   * Whether the user agreed this deploy replaces a model built in the app
   * (decision 0020 §5). Undefined when the CLI predates the option.
   */
  readonly takeOwnership: boolean | undefined;
};

export type CurrentDeploymentGuardState = {
  readonly revision: string | null;
  readonly releaseIdentity: string | null;
  readonly restored: boolean;
  /** The live release was authored in the app. */
  readonly cloudAuthored: boolean;
};

const submissionGuard = new AsyncLocalStorage<DeploymentSubmissionGuard>();

export function parseDeploymentSubmissionGuard(request: Request): DeploymentSubmissionGuard {
  const expectedHeader = request.headers.get("x-hypequery-expected-activation-revision");
  const replaceHeader = request.headers.get("x-hypequery-replace-restored");
  const ownershipHeader = request.headers.get("x-hypequery-take-ownership");
  if (expectedHeader !== null && expectedHeader !== "none" && !SHA256_HEX.test(expectedHeader)) {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_BAD_REQUEST",
      "The expected activation revision is invalid.",
    );
  }
  if (replaceHeader !== null && replaceHeader !== "true") {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_BAD_REQUEST",
      "The restored-deployment replacement option is invalid.",
    );
  }
  if (ownershipHeader !== null && ownershipHeader !== "true" && ownershipHeader !== "false") {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_BAD_REQUEST",
      "The take-ownership option is invalid.",
    );
  }
  return Object.freeze({
    expectedRevision:
      expectedHeader === null ? undefined : expectedHeader === "none" ? null : expectedHeader,
    replaceRestored: replaceHeader === "true",
    takeOwnership: ownershipHeader === null ? undefined : ownershipHeader === "true",
  });
}

export function withDeploymentSubmissionGuard<T>(
  guard: DeploymentSubmissionGuard,
  callback: () => T,
) {
  return submissionGuard.run(guard, callback);
}

export const TAKE_OWNERSHIP_MESSAGE =
  "The live model was built in hypequery. Deploying replaces it, and the project is then " +
  "managed in code: its model can no longer be edited in the hypequery app. Run the command again with " +
  "--take-ownership to do this intentionally.";

export function assertDeploymentSubmissionGuard(
  guard: DeploymentSubmissionGuard,
  current: CurrentDeploymentGuardState,
  incomingReleaseIdentity: string,
  /** Only a code deploy can take ownership from an app model; the app publishes never do. */
  incomingSource: "code" | "chat" = "code",
) {
  if (guard.expectedRevision !== undefined && guard.expectedRevision !== current.revision) {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      "The live deployment changed while this deployment was being prepared. Run the command again.",
    );
  }
  if (
    current.restored &&
    current.releaseIdentity !== incomingReleaseIdentity &&
    (guard.expectedRevision === undefined || !guard.replaceRestored)
  ) {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      guard.expectedRevision === undefined
        ? "The live deployment is a restored release. Update the hypequery CLI before replacing it."
        : "The live deployment is a restored release. Run the command again with --replace-restored to replace it intentionally.",
    );
  }
  if (
    incomingSource === "code" &&
    current.cloudAuthored &&
    current.releaseIdentity !== incomingReleaseIdentity &&
    guard.takeOwnership !== true
  ) {
    throw new DeploymentIntakeError(
      "HQ_INTAKE_CONFLICT",
      guard.takeOwnership === undefined
        ? "The live model was built in hypequery. Update the hypequery CLI before replacing it."
        : TAKE_OWNERSHIP_MESSAGE,
    );
  }
}

export function currentDeploymentSubmissionGuard(): DeploymentSubmissionGuard {
  return (
    submissionGuard.getStore() ?? {
      expectedRevision: undefined,
      replaceRestored: false,
      takeOwnership: undefined,
    }
  );
}
