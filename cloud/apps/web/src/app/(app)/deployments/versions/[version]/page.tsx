import { notFound } from "next/navigation";
import { PageContent } from "@/components/ui/page-section";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { LimitedDataNotice } from "@/components/app/limited-data-notice";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { PublishedVersionDetail } from "@/components/deployments/published-version-detail";
import { loadDeploymentsPage } from "../../page-access";
import {
  getPublishedVersion,
  listPublishedVersions,
  parseVersionLabel,
} from "@/lib/deployments/versions";

export const dynamic = "force-dynamic";

export default async function PublishedVersionPage({
  params,
}: {
  params: Promise<{ version: string }>;
}) {
  const page = await loadDeploymentsPage();
  if (!page) return <WorkspaceAccessNotice />;
  const { target } = page;
  if (!(await seesEveryDataset(target.project.id, page.context.session.user.id)))
    return <LimitedDataNotice />;
  const number = parseVersionLabel((await params).version);
  if (number === null) notFound();
  const [version, history] = await Promise.all([
    getPublishedVersion(target.project.id, number),
    listPublishedVersions(target.project.id, 20),
  ]);
  if (!version) notFound();
  return (
    <PageContent>
      <PublishedVersionDetail
        key={`${target.project.id}:${version.label}`}
        version={version}
        versions={history.versions}
        currentVersion={history.currentVersion}
      />
    </PageContent>
  );
}
