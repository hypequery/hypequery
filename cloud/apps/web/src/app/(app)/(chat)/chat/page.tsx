import Link from "next/link";
import { listMyMetricRequests } from "@/lib/assistant/metric-requests";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { SemanticDraftWorkspace } from "@/components/semantic-draft/semantic-draft-workspace";
import {
  PublishedChat,
  type PublishedDatasetSummary,
} from "@/components/assistant/published/published-chat";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getCurrentPublishedVersion } from "@/lib/deployments/versions";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { PLACEHOLDER_APP_ORIGIN } from "@/lib/endpoints/placeholder-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { getWorkspaceDraft } from "@/lib/datasets/overview";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";
import { readOnboardingPreference } from "@/lib/onboarding/preference-store";
import { loadDraftState, openWorkingDraft } from "@/lib/semantic-draft/draft-view";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";
import { DASHBOARDS_HREF } from "@/lib/dashboards/routes";
import { connectionTarget } from "@/components/app/connection-target";
import {
  publishedDataSummary,
  publishedStarterChips,
  publishedStarters,
} from "@/lib/assistant/published-starters";
import { scopedByColumn } from "@/lib/customer-access/contract-customer-scope";
import { currentRowsAnswerNotes } from "@/lib/datasets/current-rows";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ChatUnavailable } from "@/components/assistant/chat-unavailable";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  const first = (value: string | string[] | undefined) =>
    typeof value === "string" ? value : value?.[0];
  const threadId = UUID.test(first(query.thread) ?? "") ? first(query.thread) : null;
  // "Edit with chat": the dashboard opens beside the chat.
  const dashboardId = UUID.test(first(query.dashboard) ?? "") ? first(query.dashboard) : null;
  // An answer's trace beside the chat: run_query's tool_use id.
  const traceId = /^[A-Za-z0-9_-]{1,128}$/.test(first(query.trace) ?? "")
    ? first(query.trace)!
    : null;
  // Analysts ask Production and keep dashboards; drafts and the model are the editors' (0014 §4).
  if (!can(role, "deployment:publish")) {
    const [version, active, myRequests] = await Promise.all([
      getCurrentPublishedVersion(target.project.id),
      readActiveDeploymentContract(target.target),
      // Their requests to the team, with its replies from the Inbox.
      listMyMetricRequests(target.project.id, context.session.user.id).catch(() => []),
    ]);
    if (!version.currentVersion || !active)
      return (
        <p role="status" className="p-6 text-base text-muted-foreground">
          Nothing is published yet. Once your team publishes the data model, you can ask about it
          here.
        </p>
      );
    return (
      <PublishedChat
        published
        starters={publishedStarterChips(active.deployment, role)}
        summary={publishedDataSummary(active.deployment, role)}
        drafts={[]}
        welcome={null}
        datasets={active.deployment.datasets.map((dataset) => dataset.name)}
        datasetNotes={currentRowsAnswerNotes(active.deployment.datasets)}
        threadId={threadId}
        dashboardId={dashboardId}
        traceId={traceId}
        modelHidden
        myRequests={myRequests}
      />
    );
  }
  const selected = first(query.draft);
  if (selected === undefined) {
    const [version, drafts, active] = await Promise.all([
      getCurrentPublishedVersion(target.project.id),
      listProjectDrafts(target.project.id),
      readActiveDeploymentContract(target.target),
    ]);
    if (!version.currentVersion) {
      if (!(await hasClickHouseConnection(target.project.id))) redirect("/onboarding/clickhouse");
      const draft =
        drafts.find(
          (item) => item.source === "chat" && item.createdByUserId === context.session.user.id,
        ) ?? drafts.find((item) => item.source === "chat");
      // The chat always opens on its draft's address, so the page is drawn once, not
      // again (remounted) when the draft's id arrives. A member's first visit starts it.
      const opened = draft ?? (await openWorkingDraft(target, context.session.user.id));
      if ("id" in opened) redirect(`/chat?draft=${encodeURIComponent(opened.id)}`);
      return (
        <ChatUnavailable
          message={opened.error}
          connection={opened.connection}
          canManageConnection={can(role, "connection:manage")}
        />
      );
    }
    const datasets: PublishedDatasetSummary[] =
      active?.deployment.datasets.map((dataset) => ({
        name: dataset.name,
        description: dataset.description ?? null,
        measures: dataset.measures.length,
        dimensions: dataset.dimensions.length,
        scopedBy: scopedByColumn(dataset),
        path: dataset.endpoint?.path ?? null,
      })) ?? [];
    let host: string | null = null;
    try {
      host = new URL(customerEndpointOrigin(target.project.endpointSlug)).host;
    } catch {}
    const heldDraft = drafts.find(
      (draft) => draft.id === first(query.heldDraft) && draft.source === "chat",
    );
    return (
      <>
        {heldDraft ? (
          <p className="shrink-0 border-b border-border px-4 py-3 text-base">
            Passing measures are published. Held measures remain in{" "}
            <Link className="underline" href={`/chat?draft=${encodeURIComponent(heldDraft.id)}`}>
              {heldDraft.name}
            </Link>
            , ready to edit and verify.
          </p>
        ) : null}
        <PublishedChat
          published
          {...(active
            ? {
                starters: publishedStarterChips(active.deployment, role),
                summary: publishedDataSummary(active.deployment, role),
              }
            : {})}
          drafts={drafts
            .filter((draft) => draft.source === "chat")
            .map((draft) => ({ id: draft.id, name: draft.name }))}
          welcome={
            active && first(query.published) === "1"
              ? {
                  host,
                  datasets,
                  // The MCP URL isn't secret; approving a client is Admin-only.
                  connection: can(role, "workspace:view")
                    ? {
                        mcp: connectionTarget(target, "").mcp,
                        teamMcp: new URL(
                          `/api/gateway/${encodeURIComponent(target.project.protocolName)}/mcp`,
                          // Required at start-up, so the placeholder is only ever seen in a test.
                          process.env.BETTER_AUTH_URL ?? PLACEHOLDER_APP_ORIGIN,
                        ).toString(),
                        queryScope: `${target.project.id}:${active.activationRevision}`,
                        canManageKeys: can(role, "credentials:manage"),
                        answers: publishedStarters(active.deployment, role),
                      }
                    : undefined,
                }
              : null
          }
          datasets={active?.deployment.datasets.map((dataset) => dataset.name) ?? []}
          datasetNotes={currentRowsAnswerNotes(active?.deployment.datasets ?? [])}
          threadId={threadId}
          dashboardId={dashboardId}
          traceId={traceId}
        />
      </>
    );
  }
  // First-time setup needs a saved connection, whichever draft link brought the user here.
  if (!target.project.currentRevision && !(await hasClickHouseConnection(target.project.id)))
    redirect("/onboarding/clickhouse");
  const named = await getWorkspaceDraft(target.project.id, target.target, selected);
  if (!named)
    return (
      <ErrorNotice
        message="Draft not found in this project. Select Production or another draft."
        className={cn("py-4", DATASET_PAGE_PADDING_X)}
      />
    );
  if (named.source === "code") redirect(`/datasets?draft=${encodeURIComponent(named.id)}`);
  // Loaded here, so the route's loading.tsx is the draft chat's only loading state.
  const initialState = await loadDraftState(
    target,
    {
      userId: context.session.user.id,
      organizationSlug: context.organization.slug,
      role,
    },
    named.id,
    readOnboardingPreference,
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SemanticDraftWorkspace
        key={named.id}
        firstDeployment={!target.project.currentRevision}
        initialDraftId={named.id}
        initialState={initialState}
        shellSelection
        doneHref="/datasets"
        doneLabel="Back to Production"
      />
    </div>
  );
}
