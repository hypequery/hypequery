import type { Metadata } from "next";
import { TenantLimits } from "@/components/access/tenant-limits";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Per-customer limits" };

/** Settings › Customer access › Limits. */
export default async function CustomerLimitsPage() {
  const context = await customersPageContext();
  return (
    <PageContent>
      {context ? (
        <PageSection
          id="tenant-limits-heading"
          title="Limits"
          info="How many API and MCP queries, and how much embedded chat, each customer may use in this project. Leave a field blank for the default. A customer over a limit is refused with a retry time; your other customers keep working. Changes take effect within a minute."
        >
          <TenantLimits canManage={context.canManage} />
        </PageSection>
      ) : (
        <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
      )}
    </PageContent>
  );
}
