import { PageContent, PageSection } from "@/components/ui/page-section";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DraftsTable } from "@/components/deployments/drafts-table";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { loadDeploymentsPage } from "@/lib/deployments/page-access";

export const dynamic = "force-dynamic";

export default async function DeploymentDraftsPage() {
  const page = await loadDeploymentsPage();
  if (!page) return <WorkspaceAccessNotice />;
  const [drafts, archivedDrafts] = await Promise.all([
    listProjectDrafts(page.target.project.id),
    listProjectDrafts(page.target.project.id, true),
  ]);
  return (
    <PageContent>
      <PageSection id="deployment-drafts-heading" title="Drafts">
        <DraftsTable
          drafts={drafts}
          archivedDrafts={archivedDrafts}
          canManage={page.canManage}
          userId={page.context.session.user.id}
          canDeleteAny={page.canDeleteAny}
        />
      </PageSection>
    </PageContent>
  );
}
