import type { Metadata } from "next";
import { CustomerDetail } from "@/components/embed-admin/customer-detail";
import { PageContent } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customer" };

/** Settings › Customer access › one customer: its MCP users, keys, limits, note, and removal. */
export default async function CustomerPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const [{ tenantId }, context] = await Promise.all([params, customersPageContext()]);
  return context ? (
    <CustomerDetail
      customerId={tenantId}
      canManage={context.canManage}
      canReadKeys={context.canReadKeys}
    />
  ) : (
    <PageContent>
      <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
    </PageContent>
  );
}
