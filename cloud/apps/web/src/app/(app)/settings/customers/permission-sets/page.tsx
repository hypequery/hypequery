import type { Metadata } from "next";
import { PermissionSetsManager } from "@/components/embed-admin/permission-sets-manager";
import { PageContent, PageSection } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext, publishedFieldCatalog } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Permission sets" };

/** Settings › Customer access › Permission sets. */
export default async function PermissionSetsPage() {
  const context = await customersPageContext();
  return (
    <PageContent>
      {context ? (
        <PageSection
          id="permission-sets-heading"
          title="Permission sets"
          description="Which datasets and fields a group of your customers' users can see, and what they can do. Your backend names one in each token."
        >
          <PermissionSetsManager
            catalog={await publishedFieldCatalog(
              context.organizationId,
              context.userId,
              context.requestHeaders,
            )}
            canManage={context.canManage}
          />
        </PageSection>
      ) : (
        <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
      )}
    </PageContent>
  );
}
