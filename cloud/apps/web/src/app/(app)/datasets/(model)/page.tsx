import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SemanticDraftWorkspace } from "@/components/semantic-draft/semantic-draft-workspace";
import { readOnboardingPreference } from "@/lib/onboarding/preference-store";
import { loadDraftState } from "@/lib/semantic-draft/draft-view";
import { DatasetWorkspace } from "@/components/datasets/dataset-workspace";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import {
  getDatasetInventory,
  getDraftDatasetInventory,
  getWorkspaceDraft,
  type DatasetWorkspace as DatasetWorkspaceData,
} from "@/lib/datasets/overview";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { can } from "@/lib/organizations/capabilities";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { draftWorkspaceHref } from "@/components/app/workspace-selection";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/components/ui/error-notice";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function DatasetsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "workspace:view")) return <WorkspaceAccessNotice />;

  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));

  const params = await searchParams;
  const requestedFile = params.file;
  const selectedFile = typeof requestedFile === "string" ? requestedFile : requestedFile?.[0];
  const requestedDraft = typeof params.draft === "string" ? params.draft : params.draft?.[0];
  if (requestedDraft !== undefined) {
    const named = await getWorkspaceDraft(target.project.id, target.target, requestedDraft);
    if (!named)
      return (
        <ErrorNotice
          message="Draft not found in this project. Select Production or another draft."
          className={cn("py-4", DATASET_PAGE_PADDING_X)}
        />
      );
    if (named.source === "chat")
      return (
        <div className="flex min-h-0 w-full flex-1 flex-col">
          <SemanticDraftWorkspace
            key={named.id}
            // Loaded here, so the route's loading.tsx is the model's only loading state.
            initialState={await loadDraftState(
              target,
              {
                userId: context.session.user.id,
                organizationSlug: context.organization.slug,
                role: context.membership.role,
              },
              named.id,
              readOnboardingPreference,
            )}
            firstDeployment={!target.project.currentRevision}
            initialDraftId={named.id}
            shellSelection
            initialView="model"
            doneHref="/datasets"
            doneLabel="Back to Production"
          />
        </div>
      );
    const [preview, connectionConfigured] = await Promise.all([
      getDraftDatasetInventory(target.project.id, target.target, named.id),
      hasClickHouseConnection(target.project.id),
    ]);
    if (!preview)
      return (
        <ErrorNotice
          message="This draft's saved model is unavailable. Select Production or another draft."
          className={cn("py-4", DATASET_PAGE_PADDING_X)}
        />
      );
    return (
      <DatasetWorkspace
        workspace={JSON.parse(JSON.stringify(preview.workspace)) as DatasetWorkspaceData}
        canManage={false}
        canConfigure={can(context.membership.role, "connection:manage")}
        codeManaged={preview.source === "code"}
        connectionConfigured={connectionConfigured}
        selectedFile={selectedFile}
        draftName={preview.source === "code" ? preview.name : undefined}
      />
    );
  }
  const requestedDeployment = params.deployment;
  const [connectionConfigured, managedBy, workspace] = await Promise.all([
    hasClickHouseConnection(target.project.id),
    readManagedBy(target.project.id),
    getDatasetInventory(
      target.project.id,
      target.target,
      typeof requestedDeployment === "string" ? requestedDeployment : requestedDeployment?.[0],
    ),
  ]);
  if (!workspace.activeReleaseIdentity && !requestedDeployment) {
    const drafts = await listProjectDrafts(target.project.id);
    const draft =
      drafts.find((draft) => draft.createdByUserId === context.session.user.id) ?? drafts[0];
    // Before the first publish, a chat draft opens in its conversation, not the empty model.
    // Chat sends a code-managed project back here, so its drafts stay in Data model.
    if (draft) redirect(draftWorkspaceHref(draft, managedBy === "code" ? "/datasets" : undefined));
    if (managedBy !== "code" && can(context.membership.role, "deployment:publish"))
      redirect(connectionConfigured ? "/chat" : "/onboarding/clickhouse");
  }
  // Protocol validation returns immutable objects with null prototypes. Convert
  // the inventory to plain JSON data before crossing into Client Components.
  const clientWorkspace = JSON.parse(JSON.stringify(workspace)) as DatasetWorkspaceData;

  return (
    <DatasetWorkspace
      workspace={clientWorkspace}
      canManage={can(context.membership.role, "deployment:publish")}
      canConfigure={can(context.membership.role, "connection:manage")}
      codeManaged={managedBy === "code"}
      connectionConfigured={connectionConfigured}
      selectedFile={selectedFile}
    />
  );
}
