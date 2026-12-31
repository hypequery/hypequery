import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { embedFieldCatalog } from "@/lib/embed-admin/field-catalog";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

/**
 * What every Settings › Customer access › Customers page needs: the member's rights, or null
 * when they can't see customer settings at all.
 */
export async function customersPageContext() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  const role = context.membership.role;
  if (!can(role, "embed:view")) return null;
  return {
    organizationId: context.organization.id,
    userId: context.session.user.id,
    requestHeaders,
    canManage: can(role, "embed:manage"),
    /** Reading the project's API keys, to show the ones bound to a customer. */
    canReadKeys: can(role, "credentials:manage"),
    /** Choosing how users sign in can create a server key, so it needs both rights. */
    canManageAccess: can(role, "embed:manage") && can(role, "credentials:manage"),
  };
}

/** The live release's published fields the member may see, for the permission set editor. */
export async function publishedFieldCatalog(
  organizationId: string,
  userId: string,
  requestHeaders: Headers,
) {
  const target = await getDefaultDeploymentTarget(organizationId, requestHeaders);
  const live = target
    ? await readMemberContract({ projectId: target.project.id, userId }, target.target)
    : null;
  return embedFieldCatalog(live?.deployment);
}

/** Where a customer's backend syncs its customers to; null without a project. */
export async function customerApiOrigin(organizationId: string, requestHeaders: Headers) {
  const target = await getDefaultDeploymentTarget(organizationId, requestHeaders);
  try {
    return target ? customerEndpointOrigin(target.project.endpointSlug) : null;
  } catch {
    return null;
  }
}

export const NO_ACCESS = "Ask an organisation owner or admin for access to customer settings.";
