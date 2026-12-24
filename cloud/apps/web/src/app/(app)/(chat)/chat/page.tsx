import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { UUID } from "@/lib/id-patterns";
import { setupRoute } from "@/lib/onboarding/stage";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { analystChat } from "./analyst-chat";
import { draftChat } from "./draft-chat";
import { productionChat } from "./production-chat";

export const dynamic = "force-dynamic";

/** Chat: into the selected draft, or on Published, where a change starts a draft. */
export default async function DatasetsModelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  const role = context.membership.role;
  if (!can(role, "chat:ask")) return <WorkspaceAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  // Code-managed projects have no chat; Analysts, who can't see the model, keep their dashboards.
  if ((await readManagedBy(target.project.id)) === "code")
    redirect(can(role, "workspace:view") ? "/datasets" : DASHBOARDS_HREF);
  const query = await searchParams;
  const one = (name: string) => {
    const value = query[name];
    return typeof value === "string" ? value : value?.[0];
  };
  const matching = (name: string, shape: RegExp) => {
    const value = one(name);
    return value && shape.test(value) ? value : null;
  };
  const beside = {
    threadId: matching("thread", UUID),
    // "Edit with chat": the dashboard opens beside the chat.
    dashboardId: matching("dashboard", UUID),
    // An answer's trace beside the chat: run_query's tool_use id.
    traceId: matching("trace", /^[A-Za-z0-9_-]{1,128}$/),
  };
  const page = { target, role, userId: context.session.user.id };
  // Analysts ask Production and keep dashboards; drafts and the model are the editors' (0014 §4).
  if (!can(role, "deployment:publish")) return analystChat({ ...page, beside });
  const selected = one("draft");
  if (selected === undefined)
    return productionChat({
      ...page,
      beside,
      justPublished: one("published") === "1",
      heldDraftId: one("heldDraft") ?? null,
    });
  return draftChat({
    ...page,
    organizationSlug: context.organization.slug,
    draftId: selected,
  });
}
