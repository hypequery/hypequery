import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { getWorkspaceDraft } from "@/lib/datasets/overview";
import { setupRoute } from "@/lib/onboarding/stage";
import { LimitedDataNotice } from "@/components/app/limited-data-notice";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { cn } from "@/lib/utils";

export type DraftPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type Draft = NonNullable<Awaited<ReturnType<typeof getWorkspaceDraft>>>;
type Member = { readonly organizationId: string; readonly userId: string };

/**
 * The draft `?draft=` names in the open project, for members who may publish.
 * `denied` is what to show instead: no access, or no such draft (`purpose`
 * says what it was wanted for).
 */
export async function loadDraftPage(
  { searchParams }: DraftPageProps,
  purpose: string,
): Promise<{ draft: Draft; member: Member } | { denied: ReactNode }> {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "deployment:publish"))
    return { denied: <WorkspaceAccessNotice /> };
  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));
  if (!(await seesEveryDataset(target.project.id, context.session.user.id)))
    return { denied: <LimitedDataNotice /> };
  const id = [(await searchParams).draft].flat()[0];
  const draft = id ? await getWorkspaceDraft(target.project.id, target.target, id) : undefined;
  if (!draft)
    return {
      denied: (
        <p role="alert" className={cn("py-4 text-base", DATASET_PAGE_PADDING_X)}>
          Select a draft from this project to {purpose}.
        </p>
      ),
    };
  return {
    draft,
    member: { organizationId: context.organization.id, userId: context.session.user.id },
  };
}
