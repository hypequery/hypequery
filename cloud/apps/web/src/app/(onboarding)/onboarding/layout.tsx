import type { ReactNode } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { AnalyticsIdentity } from "@/components/app/analytics-identity";
import { PlanLimitRefusals } from "@/components/billing/plan-limit-refusals";
import { FunnelTracker } from "@/components/onboarding/funnel-tracker";
import { auth } from "@/auth";
import { OnboardingShell } from "@/components/onboarding/onboarding-shell";
import { listConnectedClickHouseProjectIds } from "@/lib/clickhouse/connection-store";
import { instanceHasEntitlement } from "@/lib/entitlements/instance";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget, listDeploymentTargets } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

export default async function OnboardingLayout({ children }: { children: ReactNode }) {
  const requestHeaders = new Headers(await headers());
  const session = await auth.api.getSession({ headers: requestHeaders });

  if (!session?.user) {
    redirect("/login");
  }

  // Setting up a second project is optional: with another project to go back to, the
  // switcher stays in the header. A first-time member has no organisation or project yet.
  const context = await getOrganizationContext(requestHeaders);
  const canView = context ? can(context.membership.role, "workspace:view") : false;
  const [targets, selected, connected] =
    context && canView
      ? await Promise.all([
          listDeploymentTargets(context.organization.id),
          getDefaultDeploymentTarget(context.organization.id, requestHeaders),
          listConnectedClickHouseProjectIds(context.organization.id),
        ])
      : [[], null, []];

  return (
    <OnboardingShell
      founderCall={instanceHasEntitlement("cloud-billing")}
      projects={
        selected && targets.length > 1
          ? { targets, selectedProjectId: selected.project.id, connectedProjectIds: connected }
          : undefined
      }
    >
      <FunnelTracker />
      <AnalyticsIdentity
        userId={session.user.id}
        organizationId={session.session.activeOrganizationId ?? undefined}
      />
      <PlanLimitRefusals>{children}</PlanLimitRefusals>
    </OnboardingShell>
  );
}
