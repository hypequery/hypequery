import { json, managerRequest } from "@/lib/organizations/access-request";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import type { ProjectManager } from "./limit-store";

type Target = NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>;

/** An Owner or Admin's request about the project they have open, or why not. */
export async function projectManagerRequest(
  request: Request,
): Promise<{ readonly actor: ProjectManager; readonly target: Target["target"] } | Response> {
  const manager = await managerRequest(request);
  if (manager instanceof Response) return manager;
  const found = await getDefaultDeploymentTarget(manager.organizationId, request.headers);
  if (!found) return json({ error: "Create a project first." }, 409);
  return { actor: { ...manager, projectId: found.project.id }, target: found.target };
}
