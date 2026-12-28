import type { ReactNode } from "react";
import { headers } from "next/headers";
import { SettingsNavigation } from "@/components/settings/settings-navigation";
import { auditLogViewerEnabled } from "@/ee/audit-log/access";
import { customRetentionEnabled } from "@/ee/data-retention/access";
import { isHostedCloud } from "@/lib/entitlements/instance";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can, canViewWorkspace } from "@/lib/organizations/capabilities";
import { hasCustomRetention } from "@/lib/retention/periods";
import { readRetention } from "@/lib/retention/store";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const context = await getOrganizationContext(await headers());
  // The role first: most members can't read the log, so their pages skip the plan lookup.
  const canReadAudit =
    !!context &&
    can(context.membership.role, "audit:read") &&
    (await auditLogViewerEnabled(context.organization.id));
  // Periods set before a licence ended still apply, so their page stays.
  const canManageRetention =
    !!context &&
    can(context.membership.role, "organization:manage") &&
    ((await customRetentionEnabled(context.organization.id)) ||
      hasCustomRetention(await readRetention(context.organization.id)));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SettingsNavigation
        canViewWorkspace={!!context && canViewWorkspace(context.membership.role)}
        canManageOrganization={!!context && can(context.membership.role, "organization:manage")}
        canManageKeys={!!context && can(context.membership.role, "credentials:manage")}
        canReadAudit={canReadAudit}
        canManageRetention={canManageRetention}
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
