import { describe, expect, it } from "vitest";

import { deploymentCliInstructions } from "./cli-instructions";

describe("deployment CLI instructions", () => {
  it("binds the deploy command to the selected project and the fixed production token", () => {
    const commands = deploymentCliInstructions({
      target: { project: "acme:analytics" },
      cloudOrigin: "https://cloud.hypequery.com",
      deploymentEndpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
    });

    expect(commands.login).toBe(
      "npx --yes --package=@hypequery/cli@1.31.0 hypequery login --cloud-url https://cloud.hypequery.com",
    );
    // The app's CLI authorize page refuses `login --environment`.
    expect(commands.login).not.toContain("--environment");
    expect(commands.deploy).toBe(
      "npx --yes --package=@hypequery/cli@1.31.0 hypequery deploy analytics/cloud.ts --project acme:analytics --environment production",
    );
    expect(commands.environment).toContain(
      "HYPEQUERY_DEPLOYMENT_ENDPOINT=https://cloud.hypequery.com/v1/deployments/submissions",
    );
  });

  it("deploys a Python model by building its bundle, then releasing and submitting it", () => {
    const { python } = deploymentCliInstructions({
      target: { project: "acme:analytics" },
      cloudOrigin: "https://cloud.hypequery.com",
      deploymentEndpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
    });

    expect(python.build).toBe("python -m analytics.cloud");
    expect(python.release).toBe(
      "npx --yes --package=@hypequery/cli@1.31.0 hypequery deployment:release analytics/hypequery-deployment --project acme:analytics --environment production",
    );
    expect(python.submit).toBe(
      "npx --yes --package=@hypequery/cli@1.31.0 hypequery deployment:submit analytics/hypequery-deployment --release analytics/hypequery-deployment.release.json",
    );
  });

  it("uses visible placeholders until the deployment target loads", () => {
    const commands = deploymentCliInstructions({
      target: null,
      cloudOrigin: "http://localhost:3000",
      deploymentEndpoint: "http://localhost:3000/v1/deployments/submissions",
    });

    expect(commands.login).not.toContain("--environment");
    expect(commands.deploy).toContain("--project <project> --environment production");
  });
});
