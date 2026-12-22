import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { Button } from "@/components/ui/button";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { auditLogExportEnabled, auditLogViewerEnabled } from "@/ee/audit-log/access";
import { AuditLogTable } from "@/ee/audit-log/audit-log-table";
import { auditLogRow, readAuditLog } from "@/ee/audit-log/viewer";
import { decodeAuditCursor } from "@/lib/audit/store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Audit log" };

export default async function AuditLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  // Before the role check: without the feature there is nothing to ask an admin for.
  if (!(await auditLogViewerEnabled(context.organization.id))) notFound();
  if (!can(context.membership.role, "audit:read")) {
    return (
      <p className="px-4 py-5 text-base text-muted-foreground">
        Ask an organisation owner or admin to view the audit log.
      </p>
    );
  }

  const parameter = (await searchParams).cursor;
  const cursor = decodeAuditCursor(typeof parameter === "string" ? parameter : null);
  const [{ events, nextCursor }, canExport] = await Promise.all([
    readAuditLog(context.organization.id, { cursor }),
    auditLogExportEnabled(context.organization.id),
  ]);

  return (
    <PageContent>
      <PageSection
        id="audit-log-heading"
        title="Audit log"
        description={`Publishes, rollbacks, members, keys and billing changes in ${context.organization.name}, newest first.`}
        actions={
          canExport ? (
            <Button asChild size="sm" variant="outline">
              <a href="/api/audit-events/export" download>
                Export CSV
              </a>
            </Button>
          ) : null
        }
      >
        <AuditLogTable rows={events.map(auditLogRow)} nextCursor={nextCursor} />
      </PageSection>
    </PageContent>
  );
}
