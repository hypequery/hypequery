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
import { LimitedDataNotice } from "@/components/app/limited-data-notice";
import { openInventory } from "@/lib/datasets/open-inventory";
import { seesEveryDataset } from "@/lib/dataset-access/member";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { draftWorkspaceHref } from "@/components/app/workspace-selection";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";
import { ErrorNotice } from "@/components/ui/error-notice";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;
type Context = NonNullable<Awaited<ReturnType<typeof getOrganizationContext>>>;
type Target = NonNullable<Awaited<ReturnType<typeof getDefaultDeploymentTarget>>>;

/** A parameter's value, the first when a link repeats it. */
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * An inventory as plain JSON: protocol validation returns immutable objects with
 * null prototypes, which can't cross into Client Components.
 */
const plain = (workspace: DatasetWorkspaceData) =>
  JSON.parse(JSON.stringify(workspace)) as DatasetWorkspaceData;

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
  const selectedFile = first(params.file);
  const draftId = first(params.draft);
  const member = { projectId: target.project.id, userId: context.session.user.id };
  const wholeModel = await seesEveryDataset(member.projectId, member.userId);
  if (draftId !== undefined)
    return wholeModel ? (
      draftModel({ context, target, draftId, selectedFile })
    ) : (
      <LimitedDataNotice />
    );
  const requestedDeployment = first(params.deployment);
  const [connectionConfigured, managedBy, workspace] = await Promise.all([
    hasClickHouseConnection(target.project.id),
    readManagedBy(target.project.id),
    getDatasetInventory(target.project.id, target.target, requestedDeployment),
  ]);
  if (!workspace.activeReleaseIdentity && !requestedDeployment && wholeModel) {
    const drafts = await listProjectDrafts(target.project.id);
    const draft =
      drafts.find((draft) => draft.createdByUserId === context.session.user.id) ?? drafts[0];
    // Before the first publish, a chat draft opens in its conversation, not the empty model.
    // Chat sends a code-managed project back here, so its drafts stay in Data model.
    if (draft) redirect(draftWorkspaceHref(draft, managedBy === "code" ? "/datasets" : undefined));
    if (managedBy !== "code" && can(context.membership.role, "deployment:publish"))
      redirect(connectionConfigured ? "/chat" : "/onboarding/clickhouse");
  }
  return (
    <DatasetWorkspace
      workspace={plain(await openInventory(member, workspace))}
      // Changing the model means a draft, which holds all of it.
      canManage={wholeModel && can(context.membership.role, "deployment:publish")}
      canConfigure={can(context.membership.role, "connection:manage")}
      codeManaged={managedBy === "code"}
      connectionConfigured={connectionConfigured}
      selectedFile={selectedFile}
    />
  );
}

const DraftUnavailable = ({ message }: { message: string }) => (
  <ErrorNotice message={message} className={cn("py-4", DATASET_PAGE_PADDING_X)} />
);

/** One draft's model: a chat draft in its editor, a code draft as a read-only preview. */
async function draftModel({
  context,
  target,
  draftId,
  selectedFile,
}: {
  context: Context;
  target: Target;
  draftId: string;
  selectedFile: string | undefined;
}) {
  const named = await getWorkspaceDraft(target.project.id, target.target, draftId);
  if (!named)
    return (
      <DraftUnavailable message="Draft not found in this project. Select Production or another draft." />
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
        />
      </div>
    );
  const [preview, connectionConfigured] = await Promise.all([
    getDraftDatasetInventory(target.project.id, target.target, named.id),
    hasClickHouseConnection(target.project.id),
  ]);
  if (!preview)
    return (
      <DraftUnavailable message="This draft's saved model is unavailable. Select Production or another draft." />
    );
  return (
    <DatasetWorkspace
      workspace={plain(preview.workspace)}
      canManage={false}
      canConfigure={can(context.membership.role, "connection:manage")}
      codeManaged={preview.source === "code"}
      connectionConfigured={connectionConfigured}
      selectedFile={selectedFile}
      draftName={preview.source === "code" ? preview.name : undefined}
    />
  );
}
