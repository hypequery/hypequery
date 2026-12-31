import type { Metadata } from "next";

import { CreateProjectDialog } from "@/components/settings/create-project-dialog";
import { ProjectSettings } from "@/components/settings/project-settings";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { listConnectedClickHouseProjectIds } from "@/lib/clickhouse/connection-store";
import { can } from "@/lib/organizations/capabilities";
import { requireWorkspaceSettings } from "../workspace-access";
import { getDefaultDeploymentTarget, listDeploymentTargets } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Projects" };

/** Settings › Projects: the organisation's projects, and a new one for Owners and Admins. */
export default async function ProjectsSettingsPage() {
  const { context, requestHeaders } = await requireWorkspaceSettings();
  const [targets, current, connected] = await Promise.all([
    listDeploymentTargets(context.organization.id),
    getDefaultDeploymentTarget(context.organization.id, requestHeaders),
    listConnectedClickHouseProjectIds(context.organization.id),
  ]);
  const canCreate = can(context.membership.role, "project:create");
  const connectedIds = new Set(connected);
  return (
    <PageContent>
      <PageSection
        id="projects-heading"
        title="Projects"
        description="Each project has its own connection, data model, keys and dashboards."
        actions={canCreate ? <CreateProjectDialog /> : null}
      >
        <ProjectSettings
          canCreate={canCreate}
          projects={targets.map((target) => ({
            id: target.project.id,
            name: target.project.name,
            slug: target.project.slug,
            connected: connectedIds.has(target.project.id),
            live: Boolean(target.project.currentRevision),
            current: target.project.id === current?.project.id,
          }))}
        />
      </PageSection>
    </PageContent>
  );
}
