import type { GitHubActionsDeploymentTarget } from "./github-actions";

import { PROTOCOL_TARGET_ENVIRONMENT } from "@/lib/projects/protocol-target";

import { HYPEQUERY_CLI_COMMAND, HYPEQUERY_CLI_UNATTENDED_COMMAND } from "@/lib/code/cli";

/** Where `analytics/cloud.py` writes the bundle; `deployment:release` writes its release beside it. */
export const PYTHON_BUNDLE_PATH = "analytics/hypequery-deployment";

export function deploymentCliInstructions({
  target,
  cloudOrigin,
  deploymentEndpoint,
}: {
  target: GitHubActionsDeploymentTarget | null;
  cloudOrigin: string;
  deploymentEndpoint: string;
}) {
  const project = target?.project ?? "<project>";

  return {
    init: `${HYPEQUERY_CLI_COMMAND} init --style datasets`,
    login: `${HYPEQUERY_CLI_COMMAND} login --cloud-url ${cloudOrigin}`,
    // Every published CLI (the pinned one included) refuses --project without
    // --environment. Drop the flag when the hypequery-core CLI follow-up (no
    // --environment, project-only deploy URLs) is released and pinned.
    deploy: `${HYPEQUERY_CLI_COMMAND} deploy analytics/cloud.ts --project ${project} --environment ${PROTOCOL_TARGET_ENVIRONMENT}`,
    /**
     * Python models deploy through the same CLI: Python writes the bundle, then
     * the CLI binds it to the target and submits it with the login credential.
     * Setup also shows the three as one block, so npm mustn't stop to ask.
     */
    python: {
      build: `python -m analytics.cloud`,
      release: `${HYPEQUERY_CLI_UNATTENDED_COMMAND} deployment:release ${PYTHON_BUNDLE_PATH} --project ${project} --environment ${PROTOCOL_TARGET_ENVIRONMENT}`,
      submit: `${HYPEQUERY_CLI_UNATTENDED_COMMAND} deployment:submit ${PYTHON_BUNDLE_PATH} --release ${PYTHON_BUNDLE_PATH}.release.json`,
    },
    /** The CLI's process environment variables, not a deployment environment. */
    environment: `HYPEQUERY_API_TOKEN=<deployment-key>\nHYPEQUERY_DEPLOYMENT_ENDPOINT=${deploymentEndpoint}`,
  };
}
