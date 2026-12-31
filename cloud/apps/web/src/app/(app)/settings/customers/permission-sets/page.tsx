import type { Metadata } from "next";
import { PermissionSetsManager } from "@/components/embed-admin/permission-sets-manager";
import { PageContent } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext, publishedFieldCatalog } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Permission sets" };

/** Settings › Customer access › Permission sets. */
export default async function PermissionSetsPage() {
  const context = await customersPageContext();
  return (
    <PageContent>
      {context ? (
        <PermissionSetsManager
          catalog={await publishedFieldCatalog(context.organizationId, context.requestHeaders)}
          canManage={context.canManage}
        />
      ) : (
        <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
      )}
    </PageContent>
  );
}
