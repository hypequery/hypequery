import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { readCustomerAccessStatus } from "@/lib/customer-access/status";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { AnalyticsIdentity } from "@/components/app/analytics-identity";
import { AppShell } from "@/components/app/app-shell";
import { PlanLimitRefusals } from "@/components/billing/plan-limit-refusals";
import { getOrganizationContext, getRequestSession } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget, listDeploymentTargets } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";
import { setupRoute } from "@/lib/onboarding/stage";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { memberMcpUrl } from "@/lib/endpoints/mcp-urls";
import { appMcpOrigin } from "@/lib/endpoints/app-origin";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { listConnectedClickHouseProjectIds } from "@/lib/clickhouse/connection-store";
import { countOpenInbox } from "@/lib/assistant/inbox";
import { serverEnvironment } from "@/lib/config/server-environment";
import { licenseWarning } from "@/lib/entitlements/license";
import { licenseSummary } from "@/lib/entitlements/license";
import { hostedOfferUrl } from "@/lib/self-hosted/hosted-offer";
import { availableUpdate } from "@/lib/self-hosted/update-check";
import { updateStore } from "@/lib/self-hosted/update-store";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const h = await headers();
  const session = await getRequestSession(new Headers(h));
  if (!session?.user) redirect("/login");

  const context = await getOrganizationContext(new Headers(h));
  if (!context) redirect(setupRoute({ organization: null }));

  const deploymentTarget = await getDefaultDeploymentTarget(
    context.organization.id,
    new Headers(h),
  );
  // No project yet: the project step, which tells a member who can't create one who can.
  if (!deploymentTarget) redirect(setupRoute({ organization: context, target: null }));
  const canView = can(context.membership.role, "workspace:view");
  // The header's Inbox is for Developers and Admins: no count is read for anyone else.
  const canInbox = can(context.membership.role, "deployment:publish");
  const [
    deploymentTargets,
    drafts,
    versions,
    managedBy,
    customerAccess,
    connected,
    inboxCount,
    update,
  ] = await Promise.all([
    listDeploymentTargets(context.organization.id),
    canView ? listProjectDrafts(deploymentTarget.project.id) : Promise.resolve([]),
    canView ? getCurrentPublishedVersion(deploymentTarget.project.id) : Promise.resolve(null),
    readManagedBy(deploymentTarget.project.id),
    // Connect offers Customer access until it is done, once there is a release to reach.
    canView && deploymentTarget.project.currentRevision
      ? readCustomerAccessStatus(deploymentTarget.project.id, deploymentTarget.target).catch(
          () => null,
        )
      : Promise.resolve(null),
    // Which projects have a connection, for the project switcher's status dots.
    canView ? listConnectedClickHouseProjectIds(context.organization.id) : Promise.resolve([]),
    canInbox
      ? countOpenInbox(deploymentTarget.project.id).catch((error: unknown) => {
          console.error("Counting the inbox failed.", error);
          return null;
        })
      : Promise.resolve(null),
    // A newer release of a self-hosted app, for Admins: null in our hosted deployment.
    can(context.membership.role, "organization:manage")
      ? availableUpdate(process.env, updateStore).catch((error: unknown) => {
          console.error("Reading the available update failed.", error);
          return null;
        })
      : Promise.resolve(null),
  ]);
  const issuer = oauthIssuer();
  return (
    <AppShell
      key={deploymentTarget.project.id}
      role={context.membership.role}
      managedBy={managedBy}
      drafts={drafts}
      published={versions?.currentVersion != null}
      customerAccessDone={customerAccess?.done ?? null}
      customerAccessMode={customerAccess?.mode ?? null}
      deploymentTargets={deploymentTargets}
      selectedProjectId={deploymentTarget.project.id}
      connectedProjectIds={connected}
      userEmail={session.user.email}
      inboxCount={inboxCount}
      feedbackEnabled={serverEnvironment().betaFeedbackEnabled}
      hostedOffer={hostedOfferUrl() ?? undefined}
      update={update ?? undefined}
      license={
        can(context.membership.role, "organization:manage")
          ? (licenseWarning(licenseSummary()) ?? undefined)
          : undefined
      }
      customerOrigin={customerEndpointOrigin(deploymentTarget.project.endpointSlug)}
      memberMcp={issuer ? memberMcpUrl(issuer, appMcpOrigin()) : undefined}
    >
      <AnalyticsIdentity
        userId={session.user.id}
        organizationId={context.organization.id}
        role={context.membership.role}
      />
      <PlanLimitRefusals>{children}</PlanLimitRefusals>
    </AppShell>
  );
}
