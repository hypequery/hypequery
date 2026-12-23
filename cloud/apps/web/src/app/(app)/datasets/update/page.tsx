import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { CodeDraftUpdate } from "@/components/deployments/code-draft-update";
import { DraftUpdateReview } from "@/components/semantic-draft/review/draft-update-review";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { can } from "@/lib/organizations/capabilities";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { getWorkspaceDraft } from "@/lib/datasets/overview";
import { loadDraftUpdatePage } from "@/lib/deployments/draft-page-data";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function DraftUpdatePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "deployment:publish")) return <WorkspaceAccessNotice />;
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  const query = await searchParams;
  const id = typeof query.draft === "string" ? query.draft : query.draft?.[0];
  const draft = id ? await getWorkspaceDraft(target.project.id, target.target, id) : undefined;
  if (!draft)
    return (
      <p role="alert" className={cn("py-4 text-base", DATASET_PAGE_PADDING_X)}>
        Select a draft from this project to update.
      </p>
    );
  if (draft.source === "code") return <CodeDraftUpdate key={draft.id} draftId={draft.id} />;
  // Loaded here, so the route's loading.tsx is the page's only loading state.
  const initial = await loadDraftUpdatePage(
    { organizationId: context.organization.id, userId: context.session.user.id },
    draft.id,
  );
  return <DraftUpdateReview key={draft.id} draftId={draft.id} initial={initial} />;
}
