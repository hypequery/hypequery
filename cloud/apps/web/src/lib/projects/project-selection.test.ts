import { describe, expect, it } from "vitest";

import type { ProvisionedDeploymentTarget } from "./provisioning";
import { summarizeProject } from "./project-selection";

function target(
  project: string,
  currentRevision: string | null = null,
): ProvisionedDeploymentTarget {
  return {
    project: {
      id: `${project}-id`,
      name: project,
      slug: project,
      protocolName: `acme:${project}`,
      endpointSlug: `acme-${project}`,
      currentRevision,
    },
    target: { project: `acme:${project}`, environment: "production" },
  };
}

describe("summarizeProject", () => {
  it("is live once the project has a release", () => {
    expect(summarizeProject(target("analytics", "a".repeat(64)))).toEqual({
      id: "analytics-id",
      name: "analytics",
      slug: "analytics",
      live: true,
    });
    expect(summarizeProject(target("billing")).live).toBe(false);
  });
});
