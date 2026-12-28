import type { Metadata } from "next";
import { headers } from "next/headers";
import { DashboardCacheSettings } from "@/components/settings/dashboard-cache-settings";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { readDashboardCacheSeconds } from "@/lib/projects/dashboard-cache";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dashboards" };

/** Settings › Dashboards: how long dashboard tiles keep results, for every dataset. */
export default async function DashboardSettingsPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  const target = context
    ? await getDefaultDeploymentTarget(context.organization.id, requestHeaders)
    : null;
  const seconds = target ? await readDashboardCacheSeconds(target.target) : null;
  return (
    <PageContent>
      <PageSection
        id="dashboard-cache-heading"
        title="Caching"
        description="How long dashboards reuse a tile's results before asking your database again."
      >
        {context && target ? (
          <DashboardCacheSettings
            seconds={seconds}
            canManage={can(context.membership.role, "deployment:publish")}
          />
        ) : (
          <p className="text-base text-muted-foreground">Create a project first.</p>
        )}
      </PageSection>
    </PageContent>
  );
}
