import { PageContent, PageSection } from "@/components/ui/page-section";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DeployReleaseDialog } from "@/components/deployments/deploy-release-dialog";
import { DeploymentOverview } from "@/components/deployments/deployment-overview";
import { RollbackToPrevious } from "@/components/deployments/rollback-to-previous";
import { getDeploymentOverview } from "@/lib/deployments/overview";
import { liveSummary } from "@/lib/deployments/release-summary";
import { getPreviousLiveVersion } from "@/lib/deployments/versions";
import { loadDeploymentsPage } from "./page-access";

export const dynamic = "force-dynamic";

export default async function DeploymentReleasesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const page = await loadDeploymentsPage();
  if (!page) return <WorkspaceAccessNotice />;
  const [overview, previous, { view }] = await Promise.all([
    getDeploymentOverview(page.target.project.id, page.target.target, {
      userId: page.context.session.user.id,
    }),
    page.canManage ? getPreviousLiveVersion(page.target.project.id) : null,
    searchParams,
  ]);
  return (
    <PageContent>
      <PageSection
        id="deployment-releases-heading"
        title="Releases"
        description={liveSummary(overview)}
        actions={
          page.canManage ? (
            <div className="flex flex-wrap items-start justify-end gap-2">
              {previous ? (
                <RollbackToPrevious
                  version={previous.version.label}
                  release={previous.version.releaseIdentity.slice(0, 8)}
                  expectedRevision={previous.expectedRevision}
                />
              ) : null}
              <DeployReleaseDialog target={overview.target} />
            </div>
          ) : null
        }
      >
        <DeploymentOverview
          initialOverview={overview}
          canManage={page.canManage}
          limited={page.limited}
          initialView={view === "versions" ? "versions" : "all"}
        />
      </PageSection>
    </PageContent>
  );
}
