import { ONBOARDING_STEP } from "@/components/onboarding/onboarding-styles";
import type { ReactNode } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { OnboardingPageHeading } from "@/components/onboarding/onboarding-page-heading";
import { CustomerDomainProvider } from "@/components/onboarding/customer-domain";
import { customerDomain, customerDomainLabel } from "@/lib/endpoints/customer-host";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";

/**
 * The first setup step names the organisation, its first project and their
 * URL. A member who can't
 * change these (an invited Developer, say) moves on, or is told who to ask
 * when the organisation has no project yet.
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
  if (!context) return form;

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
