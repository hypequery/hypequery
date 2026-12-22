import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getOrganizationContext, getRequestSession } from "@/lib/organizations/request-context";
import { workspaceHome } from "@/lib/organizations/home";

export const dynamic = "force-dynamic";

export default async function RootPage() {
  const requestHeaders = await headers();
  const session = await getRequestSession(requestHeaders);
  if (!session?.user) redirect("/login");
  // No organisation yet: the workspace pages send the user to onboarding.
  const context = await getOrganizationContext(requestHeaders);
  redirect(workspaceHome(context?.membership.role));
}
