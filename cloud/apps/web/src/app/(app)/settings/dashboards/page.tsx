import type { Metadata } from "next";
import { headers } from "next/headers";
import { DashboardCacheSettings } from "@/components/settings/dashboard-cache-settings";
import { DashboardThemeSettings } from "@/components/settings/dashboard-theme-settings";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { readDashboardTheme } from "@/lib/dashboards/theme-store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { readDashboardCacheSeconds } from "@/lib/projects/dashboard-cache";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dashboards" };

/** Settings › Dashboards: every dashboard's chart colours, and how long tiles keep results. */
export default async function DashboardSettingsPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  const target = context
    ? await getDefaultDeploymentTarget(context.organization.id, requestHeaders)
    : null;
  const [seconds, theme] = target
    ? await Promise.all([
        readDashboardCacheSeconds(target.target),
        readDashboardTheme({ projectId: target.project.id }),
      ])
    : [null, null];
  return (
    <PageContent>
      {context && theme ? (
        <PageSection
          id="dashboard-theme-heading"
          title="Theme"
          description="The chart colours of every dashboard in this project."
        >
          <DashboardThemeSettings
            theme={theme}
            canManage={can(context.membership.role, "deployment:publish")}
          />
        </PageSection>
      ) : null}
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
