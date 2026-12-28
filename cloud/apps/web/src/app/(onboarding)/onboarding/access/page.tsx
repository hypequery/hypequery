import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { CustomerAccessStep } from "@/components/access/customer-access-step";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { setupRoute } from "@/lib/onboarding/stage";

export const dynamic = "force-dynamic";

/** The code path's last step: after the first deploy, before Finish. */
export default async function CustomerAccessOnboardingPage() {
  const context = await getOrganizationContext(new Headers(await headers()));
  if (!context) redirect(setupRoute({ organization: null }));
  const role = context.membership.role;
  return (
    <CustomerAccessStep
      canView={can(role, "embed:view")}
      canManage={can(role, "embed:manage") && can(role, "credentials:manage")}
    />
  );
}
