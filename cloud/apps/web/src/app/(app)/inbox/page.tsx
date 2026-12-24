import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { InboxAccessNotice, InboxList } from "@/components/assistant/inbox/inbox-list";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

/**
 * The Inbox, for Developers and Admins (`deployment:publish`): members'
 * flags and corrections, customers' feedback and Analysts' metric requests,
 * each closed by starting a draft, or by hand. A page of its own, opened
 * from the header beside Connect. A code-managed project ships fixes from its
 * repository, not an app draft, so its items are copied out as text instead.
 */
export default async function InboxPage() {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "deployment:publish")) return <InboxAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  const managedBy = target ? await readManagedBy(target.project.id) : null;
  return <InboxList codeManaged={managedBy === "code"} />;
}
