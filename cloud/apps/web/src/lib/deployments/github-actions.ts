import { DEFAULT_GITHUB_ACTIONS_LAYOUT, githubActionsLayoutError } from "./github-actions-layout";
import { PROTOCOL_TARGET_ENVIRONMENT } from "@/lib/projects/protocol-target";

import { HYPEQUERY_CLI_VERSION } from "@/lib/code/cli";

export const GITHUB_ACTIONS_CLI_VERSION = HYPEQUERY_CLI_VERSION;

/**
 * The GitHub environment the deploy job runs in: GitHub's concept, not a
 * hypequery one. Workflows generated before projects-only told users to store
 * `HYPEQUERY_API_TOKEN` in a GitHub environment with this name, so regenerated
 * workflows keep it to still find that secret and keep its approval rules.
 */
export const GITHUB_ACTIONS_ENVIRONMENT = "production";

/** The project a workflow deploys to, by protocol name. The app has projects only. */
export type GitHubActionsDeploymentTarget = {
  readonly project: string;
};

function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function yamlString(value: string) {
  return JSON.stringify(value);
}

export function githubActionsWorkflow({
  target,
  deploymentEndpoint,
  branch = DEFAULT_GITHUB_ACTIONS_LAYOUT.branch,
  installDirectory = DEFAULT_GITHUB_ACTIONS_LAYOUT.installDirectory,
  sourceDirectory = DEFAULT_GITHUB_ACTIONS_LAYOUT.sourceDirectory,
  sourcePath = DEFAULT_GITHUB_ACTIONS_LAYOUT.sourcePath,
}: {
  target: GitHubActionsDeploymentTarget;
  deploymentEndpoint: string;
  branch?: string;
  sourcePath?: string;
  installDirectory?: string;
  sourceDirectory?: string;
}) {
  const error = githubActionsLayoutError({ branch, installDirectory, sourceDirectory, sourcePath });
  if (error) throw new Error(error);
  // Every published CLI (the pinned one included) refuses --project without
  // --environment. Drop the deploy flag below when the hypequery-core CLI
  // follow-up (no --environment, project-only deploy URLs) is released and pinned.
  // Same group as workflows generated before the project split, so a regenerated workflow
  // and an old one never deploy the same project at once.
  const concurrencyGroup = `hypequery-deploy/${encodeURIComponent(target.project)}/${encodeURIComponent(GITHUB_ACTIONS_ENVIRONMENT)}`;

  return `name: Deploy hypequery

on:
  push:
    branches:
      - ${yamlString(branch)}
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: ${yamlString(concurrencyGroup)}
  cancel-in-progress: true

jobs:
  deploy:
    name: Deploy ${target.project}
    runs-on: ubuntu-latest
    environment: ${yamlString(GITHUB_ACTIONS_ENVIRONMENT)}
    timeout-minutes: 10

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Preserve Git branch provenance
        run: git checkout -B "$GITHUB_REF_NAME" "$GITHUB_SHA"

      - name: Set up Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install dependencies
        working-directory: ${yamlString(installDirectory)}
        shell: bash
        run: |
          if [[ -f pnpm-lock.yaml ]]; then
            corepack enable
            pnpm install --frozen-lockfile
          elif [[ -f yarn.lock ]]; then
            corepack enable
            if [[ -f .yarnrc.yml ]]; then
              yarn install --immutable
            else
              yarn install --frozen-lockfile
            fi
          elif [[ -f package-lock.json ]]; then
            npm ci
          else
            echo "Commit an npm, pnpm, or Yarn lockfile before deploying." >&2
            exit 1
          fi

      - name: Deploy hypequery
        working-directory: ${yamlString(sourceDirectory)}
        shell: bash
        env:
          HYPEQUERY_API_TOKEN: \${{ secrets.HYPEQUERY_API_TOKEN }}
          HYPEQUERY_DEPLOYMENT_ENDPOINT: ${yamlString(deploymentEndpoint)}
        run: >-
          npx --yes --package=@hypequery/cli@${GITHUB_ACTIONS_CLI_VERSION} hypequery deploy ${shellQuote(sourcePath)}
          --project ${shellQuote(target.project)}
          --environment ${shellQuote(PROTOCOL_TARGET_ENVIRONMENT)}
`;
}
