import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { SavedRetention } from "@/components/settings/saved-retention";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { customRetentionEnabled } from "@/ee/data-retention/access";
import { RetentionForm } from "@/ee/data-retention/retention-form";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { hasCustomRetention } from "@/lib/retention/periods";
import { readRetention } from "@/lib/retention/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Data retention" };

/** How long this organisation keeps its history. Without the feature, only what it had set before. */
export default async function DataRetentionPage() {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  const [enabled, settings] = await Promise.all([
    customRetentionEnabled(context.organization.id),
    readRetention(context.organization.id),
  ]);
  // Before the role check: without the feature or a saved period there is nothing to ask an admin for.
  if (!enabled && !hasCustomRetention(settings)) notFound();
  if (!can(context.membership.role, "organization:manage")) {
    return (
      <p className="px-4 py-5 text-base text-muted-foreground">
        Ask an organisation owner or admin about data retention.
      </p>
    );
  }
  return (
    <PageContent>
      <PageSection
        id="data-retention-heading"
        title="Data retention"
        description={`How long hypequery keeps ${context.organization.name}'s history, in every project. Older data is permanently deleted. A longer period uses more of your Postgres disk.`}
      >
        {enabled ? <RetentionForm settings={settings} /> : <SavedRetention settings={settings} />}
      </PageSection>
    </PageContent>
  );
}
