import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { canViewWorkspace } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";

/** Where Settings opens for a member who can't see the workspace: an Analyst's dashboards. */
export const ANALYST_SETTINGS_PATH = "/settings/dashboards";

/**
 * For the Settings pages about the organisation's workspace (connection,
 * projects, usage): the signed-in member and the request headers. Anyone else
 * is sent away before the page reads anything: to sign in, or to the settings
 * they do have.
 */
export async function requireWorkspaceSettings() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!canViewWorkspace(context.membership.role)) redirect(ANALYST_SETTINGS_PATH);
  return { context, requestHeaders };
}
