import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";

/**
 * Where the CLI deploys after signing in, and to which release target: the
 * fields loopback sign-in (`/api/cli/token`) and, for a project-limited
 * device sign-in, `/api/cli/device/token` both return, so the CLI stores
 * either alike and can deploy without `--project`.
 */
export function cliDeploymentFields(origin: string, target: ProtocolDeploymentReleaseTarget) {
  return {
    deployment_endpoint: `${origin}/v1/deployments/submissions`,
    deployment_target: target,
  };
}
