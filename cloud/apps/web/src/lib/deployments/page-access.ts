import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";

/** Shared guard for the Deployments pages; `null` means the role cannot view the workspace. */
export async function loadDeploymentsPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "workspace:view")) return null;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  return {
    context,
    target,
    canManage: can(context.membership.role, "deployment:publish"),
    canDeleteAny: can(context.membership.role, "organization:manage"),
  };
}
