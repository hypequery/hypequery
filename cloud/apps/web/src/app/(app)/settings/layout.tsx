import type { ReactNode } from "react";
import { headers } from "next/headers";
import { SettingsNavigation } from "@/components/settings/settings-navigation";
import { auditLogViewerEnabled } from "@/ee/audit-log/access";
import { isHostedCloud } from "@/lib/entitlements/instance";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can, canViewWorkspace } from "@/lib/organizations/capabilities";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const context = await getOrganizationContext(await headers());
  // The role first: most members can't read the log, so their pages skip the plan lookup.
  const canReadAudit =
    !!context &&
    can(context.membership.role, "audit:read") &&
    (await auditLogViewerEnabled(context.organization.id));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SettingsNavigation
        canViewWorkspace={!!context && canViewWorkspace(context.membership.role)}
        canManageOrganization={!!context && can(context.membership.role, "organization:manage")}
        canManageKeys={!!context && can(context.membership.role, "credentials:manage")}
        canReadAudit={canReadAudit}
        canViewLicense={
          !!context && !isHostedCloud() && can(context.membership.role, "organization:manage")
        }
        canViewAccess={!!context && can(context.membership.role, "embed:view")}
      >
        {children}
      </SettingsNavigation>
    </div>
  );
}
