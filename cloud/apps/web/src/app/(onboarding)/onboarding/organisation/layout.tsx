import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { CustomerDomainProvider } from "@/components/onboarding/customer-domain";
import { OrganizationCreationRefused } from "@/ee/organization-creators/creation-refused";
import { customerDomain, customerDomainLabel } from "@/lib/endpoints/customer-host";
import { can } from "@/lib/organizations/capabilities";
import { mayCreateOrganization } from "@/lib/organizations/creation";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

/**
 * The first setup step names the organisation, its first project and their
 * URL. A member who can't
 * change these (an invited Developer, say) moves on, or is told who to ask
 * when the organisation has no project yet. So is someone with no organisation
 * who may not create one here.
 */
export default async function OrganisationStepLayout({ children }: { children: ReactNode }) {
  const h = new Headers(await headers());
  const session = await auth.api.getSession({ headers: h });
  if (!session?.user) redirect("/login");

  // The form shows the address the project will have: the domain is this deployment's.
  const form = (
    <CustomerDomainProvider
      address={{ scheme: `${customerDomain().protocol}//`, domain: customerDomainLabel() }}
    >
      {children}
    </CustomerDomainProvider>
  );
  const context = await getOrganizationContext(h);
  if (!context) {
    if (mayCreateOrganization(session.user)) return form;
    // A member with no organisation active: the form opens their first one.
    const organizations = await auth.api.listOrganizations({ headers: h });
    if (organizations.length > 0) return form;
    return (
      <OrganizationCreationRefused
        email={session.user.email}
        emailVerified={session.user.emailVerified}
      />
    );
  }

  const role = context.membership.role;
  if (can(role, "organization:manage") && can(role, "project:create")) return form;

  const target = await getDefaultDeploymentTarget(context.organization.id, h);
  if (target) redirect("/onboarding/model");
  return <NoProjectYet organization={context.organization.name} />;
}

function NoProjectYet({ organization }: { organization: string }) {
  return (
    <div className={ONBOARDING_STEP}>
      <OnboardingPageHeading
        step={1}
        title="No project yet"
        description={
          <>
            {organization} doesn&apos;t have a project yet. Ask an organisation owner or admin to
            create it, then reload this page.
          </>
        }
      />
    </div>
  );
}
