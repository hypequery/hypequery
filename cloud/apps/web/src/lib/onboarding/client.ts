import { requestJson, RequestError, withJson } from "@/lib/client/fetch";
import type { DeploymentReadiness } from "@/lib/deployments/readiness";

/** The parts of the open project the onboarding steps read. */
export interface OnboardingProject {
  readonly name: string;
  readonly protocolName: string;
  readonly endpointSlug: string;
  /** Set once something is deployed; the URL is fixed from then on. */
  readonly currentRevision: string | null;
}

/** The onboarding steps' requests. */
export const onboardingApi = {
  /** The active organisation's project, or null when it has none yet. Any other failure throws. */
  project: async (): Promise<OnboardingProject | null> => {
    try {
      const { target } = await requestJson<{ target: { project: OnboardingProject } }>(
        "/api/onboarding/deployment-target",
        undefined,
        { fallback: "Could not load the project." },
      );
      return target.project;
    } catch (failure) {
      if (failure instanceof RequestError && failure.status === 404) return null;
      throw failure;
    }
  },
  /** Creates the organisation and its first project, or updates the ones there are. */
  saveWorkspace: (input: {
    readonly organisation: { readonly name: string };
    readonly project: { readonly name: string };
    readonly slug: string;
  }) =>
    requestJson<{ organizationId: string }>("/api/onboarding/workspace", withJson("POST", input), {
      fallback: "Could not create the workspace.",
    }),
  slugAvailability: (slug: string, signal?: AbortSignal) =>
    requestJson<{ available?: boolean; error?: string }>(
      `/api/onboarding/slug?slug=${encodeURIComponent(slug)}`,
      { signal },
      { fallback: "Could not check the URL." },
    ),
  deploymentStatus: (signal?: AbortSignal) =>
    requestJson<DeploymentReadiness>(
      "/api/onboarding/deployment-status",
      { signal },
      { fallback: "Could not check deployment status." },
    ),
};
