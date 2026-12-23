import type { Metadata } from "next";
import { CustomerContextPage } from "@/components/customer-context/customer-context-page";
import { PageContent } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Context" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Settings › Customer access › Context (decision 0024 §6): the notes for
 * customers' assistants. Owners and Admins edit; Developers read.
 */
export default async function CustomerContextSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string | string[] }>;
}) {
  const [{ customer }, context] = await Promise.all([searchParams, customersPageContext()]);
  const initial = typeof customer === "string" && UUID.test(customer) ? customer : null;
  return context ? (
    <CustomerContextPage canManage={context.canManage} initialCustomer={initial} />
  ) : (
    <PageContent>
      <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
    </PageContent>
  );
}
