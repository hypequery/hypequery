import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { can, canManageConnection } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { setupStage, setupStageHref } from "@/lib/onboarding/stage";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { uploadAvailability } from "@/lib/uploads/availability";
import { ClickHouseOnboarding } from "./clickhouse-onboarding";
import { ReadOnlyConnection } from "./read-only-connection";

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
  // A Developer builds the model on the connection an Owner or Admin saved.
  if (context && target && !canManageConnection(context.membership.role)) {
    const connection = await getClickHouseConnection(context.organization.id, target.project.id);
    return (
      <ReadOnlyConnection
        connection={
          connection && {
            host: connection.host,
            database: connection.database,
            databases: [...connection.databases],
            username: connection.username,
            verifiedAt: connection.verifiedAt.toISOString(),
            origin: connection.origin,
          }
        }
      />
    );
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
