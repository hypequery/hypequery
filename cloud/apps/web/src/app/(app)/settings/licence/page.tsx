import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { LicenseDetails } from "@/components/settings/license-details";
import { instancePlan } from "@/lib/entitlements/instance-plan";
import { licenseSummary } from "@/lib/entitlements/license";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { ENTERPRISE_CONTACT_URL } from "@/lib/self-hosted/hosted-offer";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Licence" };

/** This instance's licence. A self-hosted page: our hosted deployment has plans instead. */
export default async function LicensePage() {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect("/login");
  const plan = instancePlan();
  if (plan === null) notFound();
  if (!can(context.membership.role, "organization:manage")) {
    return (
      <p className="px-4 py-5 text-base text-muted-foreground">
        Ask an organisation owner or admin about this instance&apos;s licence.
      </p>
    );
  }
  return (
    <LicenseDetails plan={plan} license={licenseSummary()} contactUrl={ENTERPRISE_CONTACT_URL} />
  );
}
