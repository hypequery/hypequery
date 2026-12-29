import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { DatasetLimitSettings } from "@/components/settings/dataset-limit-settings";
import { PageContent } from "@/components/ui/page-section";
import { datasetAccessEnabled } from "@/ee/dataset-access/access";
import { ManagedDatasetLimits } from "@/ee/dataset-access/limit-settings";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readMemberGroups } from "@/lib/dashboards/group-store";
import { datasetAccessOverview } from "@/lib/dataset-access/limit-overview";
import { readDatasetLimits } from "@/lib/dataset-access/limit-store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dataset access" };

const Notice = ({ children }: { children: string }) => (
  <p className="px-4 py-5 text-base text-muted-foreground">{children}</p>
);

/** Settings › Dataset access: which groups may use each of the project's datasets. */
export default async function DatasetAccessPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "organization:manage"))
    return <Notice>Ask an organisation owner or admin to manage dataset access.</Notice>;
  const organizationId = context.organization.id;
  const target = await getDefaultDeploymentTarget(organizationId, requestHeaders);
  if (!target) return <Notice>Create a project first.</Notice>;
  const [live, limits, groups, enabled] = await Promise.all([
    readActiveDeploymentContract(target.target),
    readDatasetLimits(target.project.id),
    readMemberGroups(organizationId),
    datasetAccessEnabled(organizationId),
  ]);
  const props = {
    projectId: target.project.id,
    ...datasetAccessOverview(live?.deployment, limits),
    groups: groups.map(({ id, name }) => ({ id, name })),
  };
  return (
    <PageContent>
      {enabled ? <ManagedDatasetLimits {...props} /> : <DatasetLimitSettings {...props} />}
    </PageContent>
  );
}
