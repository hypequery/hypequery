import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RequestLogWorkspace } from "@/components/logs/request-log-workspace";
import { TenantActivity } from "@/components/logs/tenant-activity";
import { requestLogDatasetScope } from "@/lib/request-logs/dataset-scope";
import { hasClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { setupRoute } from "@/lib/onboarding/stage";
import { readDraftBreakingWarning } from "@/lib/deployments/impact/draft-impact";
import { parseRequestLogQuery } from "@/lib/request-logs/query";
import {
  getRequestLogEntry,
  getRequestLogOverview,
  REQUEST_LOG_RETENTION_DAYS,
} from "@/lib/request-logs/store";
import { getAssistantLogOverview } from "@/lib/request-logs/assistant-store";
import { summarizeRequestLogs } from "@/lib/request-logs/model";
import { getTenantActivity } from "@/lib/request-logs/tenant-activity";
import { canViewRequestLogBodies } from "@/lib/request-logs/visibility";
import { parseRequestId, REQUEST_LOG_PARAM } from "@/lib/request-logs/request-id";
import { WorkspaceAccessNotice } from "@/components/app/workspace-access-notice";
import { can } from "@/lib/organizations/capabilities";

export const metadata: Metadata = { title: "Logs" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function LogsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  if (!context) redirect("/login");
  if (!can(context.membership.role, "workspace:view")) return <WorkspaceAccessNotice />;

  const target = await getDefaultDeploymentTarget(context.organization.id, requestHeaders);
  if (!target) redirect(setupRoute({ organization: context, target }));

  const params = await searchParams;
  const query = parseRequestLogQuery(params);
  // `?request=<id>` opens one request in the side panel: what a
  // support person follows from a request ID a customer quotes, or from a
  // failed dashboard tile. It is read on its own, whatever the filters show.
  const linkedRequestParam = params[REQUEST_LOG_PARAM];
  const linkedRequestId = parseRequestId(
    typeof linkedRequestParam === "string" ? linkedRequestParam : undefined,
  );
  const canViewBodies = canViewRequestLogBodies(context.membership.role);
  // A grant's email or name is shown where the grants themselves are.
  const canSeeEndUserLabels = can(context.membership.role, "embed:manage");
  const [drafts, limited] = await Promise.all([
    listProjectDrafts(target.project.id),
    // A member with closed datasets sees only requests on the open ones.
    requestLogDatasetScope(
      { projectId: target.project.id, userId: context.session.user.id },
      target.target,
    ),
  ]);
  const draftId = query.target.kind === "draft" ? query.target.draftId : null;
  const selectedDraft = draftId ? drafts.find((draft) => draft.id === draftId) : undefined;
  // The app and embedded chat turns are their own history, read under
  // the same project-first filter and the same page permission.
  const assistantSurface = query.assistantSurface;
  const [
    overview,
    assistantOverview,
    connectionConfigured,
    breakingWarning,
    tenantActivity,
    linkedEntry,
  ] = await Promise.all([
    assistantSurface
      ? Object.freeze({
          entries: [],
          summary: summarizeRequestLogs([]),
          retentionDays: 7,
          nextCursor: null,
        })
      : getRequestLogOverview(target.project.id, {
          ...query,
          includeRequestBodies: canViewBodies,
          includeEndUserLabels: canSeeEndUserLabels,
          ...limited,
        }),
    assistantSurface
      ? getAssistantLogOverview(target.project.id, {
          since: query.since,
          cursor: query.cursor,
          surface: assistantSurface,
          target: query.target,
          status: query.status,
          tenantId: query.tenantId,
          endUserSubjectHash: query.endUserSubjectHash,
          search: query.search,
        })
      : null,
    hasClickHouseConnection(target.project.id),
    selectedDraft && !limited
      ? readDraftBreakingWarning(target.project.id, target.target, selectedDraft)
      : undefined,
    query.tenantId && !limited
      ? getTenantActivity(target.project.id, query.tenantId, {
          since: query.since,
          includeEndUserLabels: canSeeEndUserLabels,
        })
      : undefined,
    linkedRequestId
      ? getRequestLogEntry(target.project.id, linkedRequestId, {
          includeRequestBodies: canViewBodies,
          includeEndUserLabels: canSeeEndUserLabels,
          ...limited,
        })
      : null,
  ]);

  const logsHref = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
      const scalar = typeof value === "string" ? value : value?.[0];
      if (scalar !== undefined && !["cursor", "back", REQUEST_LOG_PARAM].includes(name))
        next.set(name, scalar);
    }
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const search = next.toString();
    return search ? `/logs?${search}` : "/logs";
  };

  return (
    <RequestLogWorkspace
      key={`${target.project.id}:${JSON.stringify(params)}`}
      overview={overview}
      initialFilters={{
        query: query.search ?? "",
        timeRange: query.range,
        status: query.status ?? "all",
        cache: query.cacheStatus ?? "all",
        source: query.assistantSurface ?? query.source ?? "all",
        reason: query.reason ?? "all",
      }}
      targetFilter={{
        selected: query.target,
        draftFound: draftId === null || Boolean(selectedDraft),
        drafts: drafts.map((draft) => ({ id: draft.id, name: draft.name })),
      }}
      breakingWarning={breakingWarning ?? null}
      assistantOverview={assistantOverview}
      tenantActivity={
        tenantActivity ? (
          <TenantActivity
            activity={tenantActivity}
            rangeLabel={query.range}
            userHref={(subjectHash) => logsHref({ user: subjectHash })}
            clearHref={logsHref({ tenant: null, user: null })}
          />
        ) : null
      }
      connectionConfigured={connectionConfigured}
      hasActiveDeployment={Boolean(target.project.currentRevision)}
      canConfigure={can(context.membership.role, "connection:manage")}
      canDeploy={can(context.membership.role, "deployment:publish")}
      canViewRequestBodies={canViewBodies}
      linkedRequest={
        linkedRequestId
          ? {
              entry: linkedEntry,
              notFoundMessage: `No request with this ID in ${target.project.name}'s last ${REQUEST_LOG_RETENTION_DAYS} days. Check the project, and that the ID came from this environment: request history is best-effort and kept for ${REQUEST_LOG_RETENTION_DAYS} days.`,
            }
          : null
      }
      target={target.target}
    />
  );
}
