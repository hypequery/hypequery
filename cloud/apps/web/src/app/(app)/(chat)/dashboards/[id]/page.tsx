import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DashboardWithChat } from "@/components/dashboards/chat/dashboard-with-chat";
import { loadPublishedChatProps } from "@/lib/assistant/published-chat-props";
import { loadDashboardView } from "@/lib/dashboards/view";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Dashboard",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One dashboard, live on Published: each tile runs as the viewing
 * member, so the page carries queries and the live contract's filters, never rows.
 */
export default async function DashboardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  const role = context.membership.role;
  if (!can(role, "chat:ask")) return <WorkspaceAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  if (!UUID.test(id)) notFound();

  const [view, managedBy] = await Promise.all([
    loadDashboardView({
      projectId: target.project.id,
      target: target.target,
      userId: context.session.user.id,
      role,
      dashboardId: id,
    }),
    readManagedBy(target.project.id),
  ]);
  // Private dashboards are the owner's; anyone else gets a 404 (decision 0022 §5).
  if (!view) notFound();
  const chat = managedBy !== "code";
  // What the chat needs to open in place, for the owner who can edit with it.
  const chatData =
    chat && view.canEdit && view.dashboard.mine ? await loadPublishedChatProps(target, role) : null;
  return (
    <DashboardWithChat
      initial={view.dashboard}
      catalog={view.catalog}
      fields={view.fields}
      canEdit={view.canEdit}
      // Code-managed projects have no Production chat to edit with.
      chat={chat}
      chatData={chatData}
      theme={view.theme}
    />
  );
}
