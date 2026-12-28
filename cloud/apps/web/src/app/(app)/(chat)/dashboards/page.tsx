import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DashboardsLanding } from "@/components/dashboards/landing/dashboards-landing";
import type { DashboardSummaryJson } from "@/lib/dashboards/client";
import {
  listDashboardDocuments,
  listDashboards,
  type DashboardViewer,
} from "@/lib/dashboards/store";
import { liveState } from "@/lib/dashboards/live-state";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readDashboardTheme } from "@/lib/dashboards/theme-store";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboards",
};

/** Dashboards: the member's own and those shared with them, always on Published. */
export default async function DashboardsPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  const role = context.membership.role;
  if (!can(role, "chat:ask")) return <WorkspaceAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));

  const [{ currentVersion }, managedBy] = await Promise.all([
    getCurrentPublishedVersion(target.project.id),
    readManagedBy(target.project.id),
  ]);
  // Code-managed projects have no chat: `/chat` would send the member elsewhere.
  const chat = managedBy !== "code";
  if (!currentVersion)
    return (
      <div className="p-4 sm:px-8 sm:py-6">
        <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">Dashboards</h1>
        <p className="mt-1 max-w-xl text-base leading-relaxed text-muted-foreground">
          Dashboards open once the model is published, since every tile runs on Published.{" "}
          {chat ? (
            <Link href="/chat" className="text-foreground underline">
              Continue in Chat
            </Link>
          ) : null}
        </p>
      </div>
    );

  const scope = { projectId: target.project.id };
  const viewer = { ...scope, userId: context.session.user.id };
  const [dashboards, theme, broken] = await Promise.all([
    listDashboards(viewer),
    readDashboardTheme(scope),
    brokenTileCounts(viewer, target.target, can(role, "data:all-customers")),
  ]);
  const summaries: DashboardSummaryJson[] = dashboards.map((dashboard) => ({
    ...dashboard,
    ...(broken.get(dashboard.id) ? { brokenTileCount: broken.get(dashboard.id) } : {}),
    sharedAt: dashboard.sharedAt?.toISOString() ?? null,
    createdAt: dashboard.createdAt.toISOString(),
    updatedAt: dashboard.updatedAt.toISOString(),
  }));
  return (
    <DashboardsLanding
      dashboards={summaries}
      canEdit
      chat={chat}
      canEditTheme={can(role, "deployment:publish")}
      canDeleteAll={can(role, "organization:manage")}
      theme={theme}
    />
  );
}

/**
 * How many tiles each dashboard can't run on Published, so a broken
 * one shows on the landing card rather than only once opened. Best effort:
 * a failure here only leaves the badges off.
 */
async function brokenTileCounts(
  viewer: DashboardViewer,
  target: Parameters<typeof readActiveDeploymentContract>[0],
  allCustomers: boolean,
): Promise<ReadonlyMap<string, number>> {
  try {
    const active = await readActiveDeploymentContract(target);
    const documents = await listDashboardDocuments(viewer);
    const counts = new Map<string, number>();
    for (const dashboard of documents) {
      const drift = await liveState(dashboard.document, target, async () => active, allCustomers);
      if (drift.brokenTiles.length > 0) counts.set(dashboard.id, drift.brokenTiles.length);
    }
    return counts;
  } catch {
    return new Map();
  }
}
