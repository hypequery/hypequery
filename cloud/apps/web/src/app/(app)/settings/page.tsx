import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { canViewWorkspace } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { ANALYST_SETTINGS_PATH } from "./workspace-access";

/**
 * Settings opens on its first section. The member's own account (sign-in,
 * devices, CLI sign-ins) moved into the account menu.
 */
export default async function SettingsPage() {
  const context = await getOrganizationContext(await headers());
  if (!context) redirect("/login");
  redirect(
    canViewWorkspace(context.membership.role) ? "/settings/clickhouse" : ANALYST_SETTINGS_PATH,
  );
}
