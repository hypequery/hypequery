import type { DeploymentControlPlaneAction } from "@hypequery/deployment";
import { defineBearerToken } from "@/lib/secrets/bearer-token";

const deploymentCredentialToken = defineBearerToken({
  marker: "hqdp_v1_",
  hashDomain: "hypequery:deployment-credential:v1\0",
  name: "Deployment credential",
});

export const DEPLOYMENT_CREDENTIAL_SCOPE = "deploy:submit";
export const CLI_DEPLOYMENT_CREDENTIAL_SCOPE = "deploy:submit deploy:read-source";
export const DEPLOYMENT_CREDENTIAL_TTL_MS = 90 * 24 * 60 * 60 * 1_000;

export type IssuedDeploymentCredentialToken = {
  token: string;
  hashedToken: string;
  tokenPrefix: string;
};

export function isDeploymentCredentialToken(token: string) {
  return deploymentCredentialToken.is(token);
}

export function hashDeploymentCredentialToken(token: string) {
  return deploymentCredentialToken.hash(token);
}

export function issueDeploymentCredentialToken(
  entropy?: Uint8Array,
): IssuedDeploymentCredentialToken {
  const { token, hash, displayPrefix } = deploymentCredentialToken.issue(entropy);
  return { token, hashedToken: hash, tokenPrefix: displayPrefix };
}

export function canDeploymentCredentialAccess(
  scope: string,
  action: DeploymentControlPlaneAction | "submit" | "read-source",
) {
  const scopes = new Set(scope.split(" ").filter(Boolean));
  if (action === "submit") return scopes.has("deploy:submit");
  if (action === "read-source") return scopes.has("deploy:read-source");
  return false;
}
