import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { projects } from "@/db/schema";
import { listDeploymentTargets } from "./provisioning";
import {
  summarizeProject,
  type ProjectSummary,
  type ProjectTargetResolution,
} from "./project-selection";

export type { ProjectSummary, ProjectTargetResolution } from "./project-selection";

export async function resolveProjectTarget(
  organizationId: string,
  slug: string,
): Promise<ProjectTargetResolution> {
  const target = (await listDeploymentTargets(organizationId)).find(
    (candidate) => candidate.project.slug === slug,
  );
  return target ? { status: "found", target } : { status: "not-found" };
}

export async function listProjects(organizationId: string): Promise<ProjectSummary[]> {
  return (await listDeploymentTargets(organizationId)).map(summarizeProject);
}

/**
 * Renames a project's display name. The slug stays: it is in release targets,
 * URLs and every client's configuration.
 */
export async function renameProject(
  organizationId: string,
  projectId: string,
  name: string,
): Promise<boolean> {
  const updated = await db
    .update(projects)
    .set({ name })
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId)))
    .returning({ id: projects.id });
  return updated.length > 0;
}
