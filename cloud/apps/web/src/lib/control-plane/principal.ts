import type { CloudDeploymentPrincipal } from "./access";

/** The deployment credential a principal acts through; null for a member's session or token. */
export function principalCredentialId(principal: CloudDeploymentPrincipal): string | null {
  return principal.kind === "credential" ? principal.credentialId : null;
}

/** Who an activation records: the member, and the credential they acted through, if any. */
export function activationActor(principal: CloudDeploymentPrincipal): {
  readonly userId: string;
  readonly credentialId?: string;
} {
  const credentialId = principalCredentialId(principal);
  return { userId: principal.userId, ...(credentialId === null ? {} : { credentialId }) };
}
