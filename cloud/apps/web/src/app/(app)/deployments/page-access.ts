import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { seesEveryDataset } from "@/lib/dataset-access/member";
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
  const wholeModel = await seesEveryDataset(target.project.id, context.session.user.id);
  return {
    context,
    target,
    /** Some datasets are closed to them, so they can't open drafts, publish or roll back. */
    limited: !wholeModel,
    canManage: wholeModel && can(context.membership.role, "deployment:publish"),
    canDeleteAny: can(context.membership.role, "organization:manage"),
  };
}
