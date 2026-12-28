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
          description="How many queries, and how much assistant use, each of your customers may have in this project."
        >
          <TenantLimits canManage={context.canManage} />
        </PageSection>
      ) : (
        <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
      )}
    </PageContent>
  );
}
