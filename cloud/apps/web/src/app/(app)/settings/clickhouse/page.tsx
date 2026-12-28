import type { Metadata } from "next";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { ClickHouseSettings } from "@/components/settings/clickhouse-settings";
import { canManageConnection } from "@/lib/organizations/capabilities";
import { uploadAvailability } from "@/lib/uploads/availability";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { ClickHouseConnectionSummary } from "@/components/clickhouse/clickhouse-connection-summary";
import { requireWorkspaceSettings } from "../workspace-access";

export const metadata: Metadata = { title: "Connection" };

export default async function ClickHouseSettingsPage() {
  const { context, requestHeaders } = await requireWorkspaceSettings();
  const manage = canManageConnection(context.membership.role);
  const uploads = manage ? await uploadAvailability() : null;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  const connection = target
    ? await getClickHouseConnection(context.organization.id, target.project.id).catch(() => null)
    : null;
  return (
    <PageContent>
      <PageSection
        id="connection-heading"
        title="Connection"
        description={
          connection?.origin === "upload"
            ? "Files you've uploaded. Each loads as a table."
            : "The database your data models query. Changes are tested before they are saved."
        }
      >
        {manage ? (
          <ClickHouseSettings uploads={uploads} />
        ) : connection?.origin === "upload" ? (
          <p className="text-base text-muted-foreground">Hosted upload store.</p>
        ) : connection ? (
          <ClickHouseConnectionSummary
            connection={{ ...connection, verifiedAt: connection.verifiedAt.toISOString() }}
            className="mt-0"
          />
        ) : (
          <p className="text-base text-muted-foreground">No connection is configured.</p>
        )}
      </PageSection>
    </PageContent>
  );
}
