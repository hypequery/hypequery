import { describe, expect, it } from "vitest";

import { GITHUB_ACTIONS_CLI_VERSION, githubActionsWorkflow } from "./github-actions";

describe("GitHub Actions deployment workflow", () => {
  it("pins the CLI and binds the release to an explicit project", () => {
    const workflow = githubActionsWorkflow({
      target: { project: "acme:analytics" },
      deploymentEndpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
    });

    expect(workflow).toContain(
      `npx --yes --package=@hypequery/cli@${GITHUB_ACTIONS_CLI_VERSION} hypequery deploy 'analytics/cloud.ts'`,
    );
    // Every published CLI requires --environment alongside --project.
    expect(workflow).toContain("--project 'acme:analytics'\n          --environment 'production'");
    expect(workflow).toContain("HYPEQUERY_API_TOKEN: ${{ secrets.HYPEQUERY_API_TOKEN }}");
    expect(workflow).toContain(
      'HYPEQUERY_DEPLOYMENT_ENDPOINT: "https://cloud.hypequery.com/v1/deployments/submissions"',
    );
    // The GitHub environment existing users stored HYPEQUERY_API_TOKEN in.
    expect(workflow).toContain('    environment: "production"\n');
    expect(workflow).toContain('git checkout -B "$GITHUB_REF_NAME" "$GITHUB_SHA"');
  });

  it("keeps the Git trigger independent from the project", () => {
    const workflow = githubActionsWorkflow({
      target: { project: "acme:analytics" },
      deploymentEndpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
      branch: "release/main",
      sourcePath: "src/hypequery.ts",
    });

    expect(workflow).toContain('- "release/main"');
    expect(workflow).toContain("deploy 'src/hypequery.ts'");
    expect(workflow).not.toContain("github.ref_name");
  });

  it("supports npm, pnpm, and Yarn lockfiles", () => {
    const workflow = githubActionsWorkflow({
      target: { project: "acme:analytics" },
      deploymentEndpoint: "https://cloud.hypequery.com/deploy",
    });

    expect(workflow).toContain("pnpm install --frozen-lockfile");
    expect(workflow).toContain("yarn install --immutable");
    expect(workflow).toContain("yarn install --frozen-lockfile");
    expect(workflow).toContain("npm ci");
    expect(workflow).toContain("Commit an npm, pnpm, or Yarn lockfile before deploying.");
    expect(workflow).not.toContain("npm install\n");
  });
});

describe("repository layout", () => {
  const base = {
    target: { project: "acme:analytics" },
    deploymentEndpoint: "https://cloud.example/v1/deployments/submissions",
  };
  it("installs at the workspace root and builds from a nested package", () => {
    const workflow = githubActionsWorkflow({
      ...base,
      branch: "release/production",
      installDirectory: ".",
      sourceDirectory: "packages/analytics",
      sourcePath: "src/cloud.ts",
    });
    expect(workflow).toContain('working-directory: "."');
    expect(workflow).toContain('working-directory: "packages/analytics"');
    expect(workflow).toContain("deploy 'src/cloud.ts'");
    expect(workflow).toContain('- "release/production"');
  });
  it("separates concurrency by project", () => {
    const a = githubActionsWorkflow(base).match(/  group: (.+)/)?.[1];
    const b = githubActionsWorkflow({
      ...base,
      target: { project: "acme:other" },
    }).match(/  group: (.+)/)?.[1];
    // The same group as pre-track-X workflows for this project.
    expect(a).toBe('"hypequery-deploy/acme%3Aanalytics/production"');
    expect(a).not.toBe(b);
  });
  it.each([
    { branch: "${{ github.ref }}" },
    { branch: "main\npull_request:" },
    { sourceDirectory: "../outside" },
    { installDirectory: "/tmp" },
    { sourcePath: "${{ secrets.TOKEN }}" },
    { sourcePath: "cloud.ts\necho bad" },
  ])("rejects invalid workflow configuration: %j", (layout) => {
    expect(() => githubActionsWorkflow({ ...base, ...layout })).toThrow();
  });
  it("quotes spaces and shell metacharacters in entrypoint paths", () => {
    const workflow = githubActionsWorkflow({
      ...base,
      sourcePath: "src/customer's $(echo test).ts",
      sourceDirectory: "packages/customer analytics",
    });
    expect(workflow).toContain(`deploy 'src/customer'"'"'s $(echo test).ts'`);
    expect(workflow).toContain('working-directory: "packages/customer analytics"');
  });
});
