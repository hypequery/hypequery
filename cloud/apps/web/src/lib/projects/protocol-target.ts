import {
  validateProtocolDeploymentReleaseTarget,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";

/**
 * The app has projects only (decision 0014 §8). Core's release and invocation
 * protocol (`@hypequery/protocol` 0.18) still requires an `environment` token
 * in every target, so every app project uses this one fixed token. It is a
 * wire-format constant, never stored and never read from a URL; remove it when
 * Core's protocol drops the field.
 */
export const PROTOCOL_TARGET_ENVIRONMENT = "production";

/** The protocol release target of the project with this protocol name. */
export function projectProtocolTarget(protocolName: string): ProtocolDeploymentReleaseTarget {
  const { project, environment } = validateProtocolDeploymentReleaseTarget({
    project: protocolName,
    environment: PROTOCOL_TARGET_ENVIRONMENT,
  });
  // The protocol returns a frozen, null-prototype object. React can't pass a
  // null-prototype object from a Server Component to a Client Component, so a
  // page that handed this target to the client failed with a 500. Return a
  // plain object with the same validated fields.
  return { project, environment };
}

/**
 * The protocol name a request names, if its target is an app project target.
 * Any other environment token addresses nothing.
 */
export function protocolNameOfTarget(target: ProtocolDeploymentReleaseTarget): string | null {
  return target.environment === PROTOCOL_TARGET_ENVIRONMENT ? target.project : null;
}
