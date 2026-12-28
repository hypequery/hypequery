import { requestJson, withJson } from "@/lib/client/fetch";
import { slugify } from "@/lib/onboarding/workspace-slug";

/** The project switcher's and Settings › Projects' changes. */
export const projectsApi = {
  /** Makes it the open project; the page still has to navigate. */
  open: (projectId: string) =>
    requestJson<unknown>("/api/deployment-targets/selection", withJson("PUT", { projectId }), {
      fallback: "Could not open the project.",
    }),
  /** Creates a project and opens it. */
  create: (name: string) =>
    requestJson<unknown>(
      "/api/deployment-targets",
      withJson("POST", { project: { name, slug: slugify(name) } }),
      { fallback: "Could not create the project." },
    ),
  rename: (slug: string, name: string) =>
    requestJson<{ name: string }>(
      `/v1/projects/${encodeURIComponent(slug)}`,
      withJson("PATCH", { name }),
      { fallback: "Could not rename the project." },
    ),
};
