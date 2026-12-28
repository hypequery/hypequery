import type { Metadata } from "next";
import { CustomersList } from "@/components/embed-admin/customers-list";
import { PageContent } from "@/components/ui/page-section";
import { NO_ACCESS, customerApiOrigin, customersPageContext } from "./context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customers" };

/** Settings › Customer access › Customers: the customers this project serves, each opened into its own page. */
export default async function CustomersPage() {
  const context = await customersPageContext();
  return context ? (
    <CustomersList
      canManage={context.canManage}
      canReadKeys={context.canReadKeys}
      canManageAccess={context.canManageAccess}
      apiOrigin={await customerApiOrigin(context.organizationId, context.requestHeaders)}
    />
  ) : (
    <PageContent>
      <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
    </PageContent>
  );
}
