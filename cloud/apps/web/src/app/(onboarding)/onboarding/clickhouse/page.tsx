import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { setupStage, setupStageHref } from "@/lib/onboarding/stage";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { uploadAvailability } from "@/lib/uploads/availability";
import { ClickHouseOnboarding } from "./clickhouse-onboarding";

export const dynamic = "force-dynamic";

export default async function ClickHouseOnboardingPage() {
  const h = new Headers(await headers());
  const context = await getOrganizationContext(h);
  const target = context ? await getDefaultDeploymentTarget(context.organization.id, h) : null;
  // A member who can't build here, or a code-managed project, has no data step.
  if (context && target) {
    const stage = setupStage({
      organization: context,
      target,
      canBuild: can(context.membership.role, "deployment:publish"),
      managedBy: await readManagedBy(target.project.id),
    });
    if (stage === "workspace") redirect(setupStageHref(stage));
  }
  // Offered only where uploads are configured.
  const uploads = context ? await uploadAvailability() : null;
  // Read here so the loading state already has the shape of the screen that follows.
  const saved =
    context && target
      ? await getClickHouseConnection(context.organization.id, target.project.id).catch(() => null)
      : null;
  const savedOrigin = saved ? (saved.origin === "upload" ? "upload" : "clickhouse") : null;
  return <ClickHouseOnboarding uploads={uploads} savedOrigin={savedOrigin} />;
}
