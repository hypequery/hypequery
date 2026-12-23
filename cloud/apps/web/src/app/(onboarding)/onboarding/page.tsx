import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { setupRoute } from "@/lib/onboarding/stage";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export default async function OnboardingIndexPage() {
  const requestHeaders = await headers();
  const organization = await auth.api
    .getFullOrganization({ headers: requestHeaders })
    .catch(() => null);
  const target = organization
    ? await getDefaultDeploymentTarget(organization.id, new Headers(requestHeaders))
    : null;
  redirect(setupRoute({ organization, target }));
}
