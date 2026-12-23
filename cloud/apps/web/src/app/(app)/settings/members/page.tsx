import type { Metadata } from "next";
import { headers } from "next/headers";

import { PageContent, PageSection } from "@/components/ui/page-section";
import { OrganizationAccessManager } from "@/components/settings/organization-access-manager";
import { parseOrganizationAccessPolicy } from "@/lib/organizations/access-policy";
import {
  listOrganizationMembers,
  listPendingInvitations,
} from "@/lib/organizations/member-queries";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";
import { OrganizationSettings } from "@/components/settings/organization-settings";
import { mailProvider } from "@/lib/mail/transport";

export const metadata: Metadata = { title: "Organisation & members" };

export default async function MembersSettingsPage() {
  const context = await getOrganizationContext(await headers());
  const canManage = context && can(context.membership.role, "organization:manage");
  const [members, invitations] =
    context && canManage
      ? await Promise.all([
          listOrganizationMembers(context.organization.id),
          listPendingInvitations(context.organization.id),
        ])
      : [[], []];

  return (
    <PageContent>
      {context && canManage ? (
        <>
          <OrganizationSettings
            initialIdentity={{ name: context.organization.name, slug: context.organization.slug }}
            initialPolicy={parseOrganizationAccessPolicy(context.organization.metadata)}
          />
          <OrganizationAccessManager
            organizationId={context.organization.id}
            viewer={{ userId: context.session.user.id, role: context.membership.role }}
            initialPolicy={parseOrganizationAccessPolicy(context.organization.metadata)}
            sendsMail={mailProvider() !== null}
            initialMembers={members}
            initialInvitations={invitations.map((item) => ({
              ...item,
              expiresAt: item.expiresAt.toISOString(),
            }))}
          />
        </>
      ) : (
        <PageSection id="organisation-access-heading" title="Organisation access">
          <p className="text-base text-muted-foreground">
            Only organisation owners and admins can manage members and invitations.
          </p>
        </PageSection>
      )}
    </PageContent>
  );
}
