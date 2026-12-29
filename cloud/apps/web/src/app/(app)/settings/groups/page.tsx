import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { GroupSettings } from "@/components/settings/group-settings";
import { PageContent } from "@/components/ui/page-section";
import { memberGroupsEnabled } from "@/ee/dashboard-access/access";
import { ManagedGroupSettings } from "@/ee/dashboard-access/group-settings";
import { readMemberGroups } from "@/lib/dashboards/group-store";
import { can } from "@/lib/organizations/capabilities";
import { listOrganizationMembers } from "@/lib/organizations/member-queries";
import { getOrganizationContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Groups" };

/** Settings › Groups: the members that dashboard tags and datasets can be limited to. */
export default async function GroupsPage() {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  if (!can(context.membership.role, "organization:manage")) {
    return (
      <p className="px-4 py-5 text-base text-muted-foreground">
        Ask an organisation owner or admin to manage groups.
      </p>
    );
  }
  const organizationId = context.organization.id;
  const [groups, enabled] = await Promise.all([
    readMemberGroups(organizationId),
    memberGroupsEnabled(organizationId),
  ]);
  return (
    <PageContent>
      {enabled ? (
        <ManagedGroupSettings
          groups={groups}
          members={await listOrganizationMembers(organizationId)}
        />
      ) : (
        <GroupSettings groups={groups} />
      )}
    </PageContent>
  );
}
