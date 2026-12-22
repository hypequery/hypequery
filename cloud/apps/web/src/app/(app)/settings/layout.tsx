import type { ReactNode } from "react";
import { headers } from "next/headers";
import { SettingsNavigation } from "@/components/settings/settings-navigation";
import { auditLogViewerEnabled } from "@/ee/audit-log/access";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can, canViewWorkspace } from "@/lib/organizations/capabilities";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const context = await getOrganizationContext(await headers());
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SettingsNavigation
        canViewWorkspace={!!context && canViewWorkspace(context.membership.role)}
        canManageOrganization={!!context && can(context.membership.role, "organization:manage")}
        canManageKeys={!!context && can(context.membership.role, "credentials:manage")}
        canReadAudit={
          auditLogViewerEnabled() && !!context && can(context.membership.role, "audit:read")
        }
        canViewAccess={!!context && can(context.membership.role, "embed:view")}
      >
        {children}
      </SettingsNavigation>
    </div>
  );
}
