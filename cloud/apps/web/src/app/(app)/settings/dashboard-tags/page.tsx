import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { DashboardTagSettings } from "@/components/settings/dashboard-tag-settings";
import { PageContent } from "@/components/ui/page-section";
import { dashboardAccessEnabled } from "@/ee/dashboard-access/access";
import { DashboardAccessSettings } from "@/ee/dashboard-access/access-settings";
import { readDashboardAccess } from "@/lib/dashboards/group-store";
import { can } from "@/lib/organizations/capabilities";
import { listOrganizationMembers } from "@/lib/organizations/member-queries";
import { getOrganizationContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dashboard tags" };

/** Settings › Dashboard tags: the organisation's tags, and who the limited ones are open to. */
export default async function DashboardTagsPage() {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  if (!can(context.membership.role, "organization:manage")) {
    return (
      <p className="px-4 py-5 text-base text-muted-foreground">
        Ask an organisation owner or admin to manage dashboard tags.
      </p>
    );
  }
  const organizationId = context.organization.id;
  const [access, enabled] = await Promise.all([
    readDashboardAccess(organizationId),
    dashboardAccessEnabled(organizationId),
  ]);
  return (
    <PageContent>
      {enabled ? (
        <DashboardAccessSettings
          {...access}
          members={await listOrganizationMembers(organizationId)}
        />
      ) : (
        <DashboardTagSettings {...access} />
      )}
    </PageContent>
  );
}
