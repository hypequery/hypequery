import type { ProvisionedDeploymentTarget } from "./provisioning";

/** A project addressed by its slug, for callers that name a project instead of the selected-project cookie. */
export type ProjectTargetResolution =
  | { readonly status: "found"; readonly target: ProvisionedDeploymentTarget }
  | { readonly status: "not-found" };

/** One project as callers see it. */
export type ProjectSummary = {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** False until a release is live. */
  readonly live: boolean;
};

export function summarizeProject(target: ProvisionedDeploymentTarget): ProjectSummary {
  return {
    id: target.project.id,
    name: target.project.name,
    slug: target.project.slug,
    live: Boolean(target.project.currentRevision),
  };
}
