"use client";

import { useCallback, useMemo, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LiveDataNotice } from "@/components/app/live-data-notice";
import { DataTable } from "@/components/ui/data-table";
import { ErrorNotice } from "@/components/ui/error-notice";
import { InlineNotice } from "@/components/ui/page-section";
import { cursorPageSearch, hasPreviousCursorPage } from "@/lib/client/cursor-pages";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import type { DraftBreakingWarning as BreakingWarning } from "@/lib/deployments/impact/draft-impact";
import type { AssistantLogEntry } from "@/lib/request-logs/assistant-model";
import type { RequestLogEntry, RequestLogSummary as Summary } from "@/lib/request-logs/model";
import { requestLogRanges } from "@/lib/request-logs/query";
import { REQUEST_LOG_PARAM } from "@/lib/request-logs/request-id";
import { plural } from "@/lib/text/format";
import { cn } from "@/lib/utils";
import { assistantLogColumns } from "./assistant-log-columns";
import { AssistantRequestDetail } from "./assistant-request-detail";
import { DraftBreakingWarning } from "./draft-breaking-warning";
import { RequestDetail } from "./request-detail";
import { requestLogColumns } from "./request-log-columns";
import { RequestLogEmpty } from "./request-log-empty";
import {
  isAssistantSource,
  isNarrowed,
  readFilters,
  REQUEST_ONLY_FILTERS,
  type RequestLogFilters,
  type RequestLogTargetFilter,
} from "./request-log-filters";
import { RequestLogSummary } from "./request-log-summary";
import { RequestLogToolbar } from "./request-log-toolbar";

/** One page of a log, as the server filtered it. */
type LogOverview<Entry> = {
  readonly entries: readonly Entry[];
  readonly summary: Summary;
  readonly nextCursor: string | null;
};

export function RequestLogWorkspace({
  overview,
  retentionDays,
  initialFilters,
  connectionConfigured,
  hasActiveDeployment,
  canConfigure,
  canDeploy,
  canViewRequestBodies,
  target,
  targetFilter,
  breakingWarning,
  tenantActivity = null,
  assistantOverview = null,
  linkedRequest = null,
}: {
  overview: LogOverview<RequestLogEntry>;
  /** How long the organisation keeps request logs. */
  retentionDays: number;
  /** Assistant turns, shown instead of data requests when the source filter picks a chat. */
  assistantOverview?: LogOverview<AssistantLogEntry> | null;
  initialFilters: RequestLogFilters;
  targetFilter: RequestLogTargetFilter;
  breakingWarning: BreakingWarning | null;
  /** One customer's activity, shown when Logs is filtered to it (`?tenant=`). */
  tenantActivity?: ReactNode;
  connectionConfigured: boolean;
  hasActiveDeployment: boolean;
  canConfigure: boolean;
  canDeploy: boolean;
  canViewRequestBodies: boolean;
  /**
   * The request `?request=<id>` names, read on its own so it opens in the
   * side panel whatever the filters show; `entry` is null when it isn't in
   * this project's history.
   */
  linkedRequest?: {
    readonly entry: RequestLogEntry | null;
    readonly notFoundMessage: string;
  } | null;
  target: GitHubActionsDeploymentTarget;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // Filters change only the query string, so no loading.tsx shows; the table dims until they land.
  const [filtering, startFiltering] = useTransition();
  const [selected, setSelected] = useState<RequestLogEntry | null>(linkedRequest?.entry ?? null);
  const [selectedTurn, setSelectedTurn] = useState<AssistantLogEntry | null>(null);
  const ranges = useMemo(() => requestLogRanges(retentionDays), [retentionDays]);
  const filters = readFilters(searchParams, initialFilters, ranges);
  const draftNames = useMemo(
    () => new Map(targetFilter.drafts.map((draft) => [draft.id, draft.name])),
    [targetFilter.drafts],
  );

  const shown = assistantOverview ?? overview;
  // A changed filter starts again from the first page.
  const withoutCursor = useCallback(() => {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("cursor");
    next.delete("back");
    next.delete(REQUEST_LOG_PARAM);
    return next;
  }, [searchParams]);
  const columns = useMemo(() => {
    const tenantHref = (tenantId: string) => {
      const next = withoutCursor();
      next.delete("user");
      next.set("tenant", tenantId);
      return `${pathname}?${next.toString()}`;
    };
    return {
      requests: requestLogColumns({ onSelect: setSelected, draftNames, tenantHref }),
      turns: assistantLogColumns({ onSelect: setSelectedTurn, draftNames, tenantHref }),
    };
  }, [draftNames, pathname, withoutCursor]);
  const narrowed = isNarrowed(searchParams, assistantOverview !== null);
  const tokens =
    assistantOverview?.entries.reduce(
      (total, entry) => total + entry.inputTokens + entry.outputTokens,
      0,
    ) ?? null;
  const pagination = (noun: string) => ({
    label: `${plural(shown.entries.length, noun)} on this page`,
    hasPrevious: hasPreviousCursorPage(searchParams),
    hasNext: Boolean(shown.nextCursor),
    onPageChange: changePage,
  });

  function updateFilter(name: string, value: string) {
    const next = withoutCursor();
    if (!value || value === "all") next.delete(name);
    else next.set(name, value);
    if (name === "source" && isAssistantSource(value))
      for (const filter of REQUEST_ONLY_FILTERS) next.delete(filter);
    startFiltering(() => router.replace(`${pathname}?${next.toString()}`));
  }

  // `?draft=` is shared with the shell's draft switcher, so picking a draft
  // here and picking it there land on the same filtered page.
  function updateTarget(value: string) {
    const next = withoutCursor();
    next.delete("draft");
    next.delete("target");
    if (value === "published") next.set("target", "published");
    else if (value.startsWith("draft:")) next.set("draft", value.slice("draft:".length));
    startFiltering(() => router.replace(`${pathname}?${next.toString()}`));
  }

  // Closing a linked request drops `?request=` without reloading the list.
  function closeRequest() {
    setSelected(null);
    if (!searchParams.has(REQUEST_LOG_PARAM)) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete(REQUEST_LOG_PARAM);
    const search = next.toString();
    window.history.replaceState(null, "", search ? `${pathname}?${search}` : pathname);
  }

  // The server pages by cursor; Previous returns to the page you came from.
  function changePage(direction: "previous" | "next") {
    const next = cursorPageSearch(searchParams, direction, shown.nextCursor);
    startFiltering(() => router.push(`${pathname}?${next.toString()}`));
  }

  function openRequest(requestId: string) {
    const next = withoutCursor();
    next.set(REQUEST_LOG_PARAM, requestId);
    router.push(`${pathname}?${next.toString()}`);
  }

  return (
    <div className="min-h-full bg-background">
      {!connectionConfigured ? (
        <LiveDataNotice canConfigure={canConfigure} className="mb-3 mt-3" />
      ) : null}
      <RequestLogSummary summary={shown.summary} timeRange={filters.timeRange} tokens={tokens} />

      {targetFilter.selected.kind === "draft" && !targetFilter.draftFound ? (
        <ErrorNotice message="Draft not found in this project." className="mx-3 mt-3" />
      ) : null}
      {linkedRequest && !linkedRequest.entry && searchParams.has(REQUEST_LOG_PARAM) ? (
        <InlineNotice className="mx-3 mt-3">{linkedRequest.notFoundMessage}</InlineNotice>
      ) : null}
      {breakingWarning ? <DraftBreakingWarning warning={breakingWarning} /> : null}
      {tenantActivity}

      <RequestLogToolbar
        filters={filters}
        ranges={ranges}
        assistant={assistantOverview !== null}
        target={targetFilter}
        onFilter={updateFilter}
        onTarget={updateTarget}
        onRequest={openRequest}
      />

      <div
        aria-busy={filtering || undefined}
        className={cn("mt-3 transition-opacity", filtering && "opacity-60")}
      >
        {/* The server filters and pages both views; unsent search text changes neither. */}
        {assistantOverview ? (
          <DataTable
            columns={columns.turns}
            data={[...assistantOverview.entries]}
            ariaLabel="Assistant turns"
            emptyMessage={
              narrowed
                ? "No assistant turns match these filters."
                : `No assistant turns in the last ${filters.timeRange}. Chats appear here as people ask.`
            }
            pagination={pagination("assistant turn")}
          />
        ) : (
          <DataTable
            columns={columns.requests}
            data={[...overview.entries]}
            ariaLabel="Request logs"
            emptyMessage={
              <RequestLogEmpty
                narrowed={narrowed}
                timeRange={filters.timeRange}
                hasActiveDeployment={hasActiveDeployment}
                connectionConfigured={connectionConfigured}
                canDeploy={canDeploy}
                target={target}
              />
            }
            pagination={pagination("request")}
          />
        )}
      </div>

      <p className="mt-2 px-3 pb-3 text-xs text-muted-foreground">{retentionDays}-day history</p>

      {selected ? (
        <RequestDetail
          entry={selected}
          retentionDays={retentionDays}
          canViewRequestBodies={canViewRequestBodies}
          onClose={closeRequest}
        />
      ) : null}
      {selectedTurn ? (
        <AssistantRequestDetail
          entry={selectedTurn}
          retentionDays={retentionDays}
          onClose={() => setSelectedTurn(null)}
        />
      ) : null}
    </div>
  );
}
