import type { Metadata } from "next";
import { CUSTOMER_ACCESS_DOCS } from "@/lib/customer-access/access-mode";
import { CustomerAccess } from "@/components/access/customer-access";
import { CustomerMcpSignIn } from "@/components/access/customer-mcp-sign-in";
import { CONNECT_METHOD_DOCS } from "@/components/app/connection-target";
import { ExternalLink } from "@/components/ui/external-link";
import { PageContent, PageHeader } from "@/components/ui/page-section";
import { NO_ACCESS, customersPageContext } from "../context";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Customer access setup" };

/**
 * Settings › Customer access › Setup: the onboarding step, revisited, and
 * customer sign-in for MCP, project-wide settings that both use your
 * own login. Each customer's connected users are on that customer's page.
 */
export default async function CustomerSetupPage() {
  const context = await customersPageContext();
  return (
    <PageContent>
      {context ? (
        <>
          <PageHeader
            title="Access setup"
            actions={
              <>
                <ExternalLink href={CUSTOMER_ACCESS_DOCS}>Learn more</ExternalLink>
                <ExternalLink href={CONNECT_METHOD_DOCS["ai-sdk"]}>AI SDK guide</ExternalLink>
              </>
            }
          />
          {/* A section each, like every settings page; onboarding walks them as steps. */}
          <CustomerAccess layout="sections" canManage={context.canManageAccess} />
          <CustomerMcpSignIn canManage={context.canManage} />
        </>
      ) : (
        <p className="text-base text-muted-foreground">{NO_ACCESS}</p>
      )}
    </PageContent>
  );
}
