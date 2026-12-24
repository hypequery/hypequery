"use client";

import { useCallback, useMemo, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RiFileList2Line as ScrollText } from "@remixicon/react";
import { LiveDataNotice } from "@/components/app/live-data-notice";
import { EmptyReleaseState } from "@/components/deployments/empty-release-state";
import { DataTable } from "@/components/ui/data-table";
import { SearchInput } from "@/components/ui/search-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type {
  GatewayCacheStatus,
  RequestLogEntry,
  RequestLogSummary,
} from "@/lib/request-logs/model";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";
import type { DraftBreakingWarning as BreakingWarning } from "@/lib/deployments/impact/draft-impact";
import {
  REQUEST_LOG_CACHE_STATUSES,
  REQUEST_LOG_RANGES,
  REQUEST_LOG_REASON_FILTERS,
  REQUEST_LOG_SOURCES,
  REQUEST_LOG_STATUSES,
  type RequestLogRange,
  type RequestLogReasonFilter,
  type RequestLogSource,
  type RequestLogTarget,
} from "@/lib/request-logs/query";
import type { AssistantLogEntry, AssistantLogSurface } from "@/lib/request-logs/assistant-model";
import { ASSISTANT_LOG_SURFACES } from "@/lib/request-logs/assistant-model";
import { REFUSAL_REASONS } from "@/lib/request-logs/access-refusals";
import { DraftBreakingWarning } from "./draft-breaking-warning";
import { parseRequestId, REQUEST_LOG_PARAM } from "@/lib/request-logs/request-id";
import { cursorPageSearch, hasPreviousCursorPage } from "@/lib/client/cursor-pages";
import { RequestDetail } from "./request-detail";
import { requestLogColumns } from "./request-log-columns";
import { formatDuration, formatRate } from "./request-log-format";
import { ErrorNotice } from "@/components/ui/error-notice";
import { InlineNotice } from "@/components/ui/page-section";
import { assistantLogColumns, formatTokens } from "./assistant-log-columns";
import { AssistantRequestDetail } from "./assistant-request-detail";

type RequestLogOverview = {
  readonly entries: readonly RequestLogEntry[];
  readonly summary: RequestLogSummary;
  readonly retentionDays: number;
  readonly nextCursor: string | null;
};
type TimeRange = RequestLogRange;
type StatusFilter = "all" | (typeof REQUEST_LOG_STATUSES)[number];
type CacheFilter = "all" | GatewayCacheStatus;
/** Assistant turns, shown instead of data requests when picked. */
type AssistantLogOverview = {
  readonly entries: readonly AssistantLogEntry[];
  readonly summary: RequestLogSummary;
  readonly retentionDays: number;
  readonly nextCursor: string | null;
};
type SourceFilter = "all" | RequestLogSource | AssistantLogSurface;
type ReasonFilter = "all" | RequestLogReasonFilter;

function reasonLabel(reason: ReasonFilter) {
  if (reason === "all") return "All reasons";
  if (reason === "refused") return "Any refusal";
  return REFUSAL_REASONS[reason].title;
}

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: "All statuses",
  success: "Successful",
  error: "Errors",
};

const CACHE_LABELS: Record<CacheFilter, string> = {
  all: "All cache results",
  hit: "Cache hit",
  miss: "Cache miss",
  bypass: "Cache bypass",
  "not-applicable": "Cache N/A",
};

const SOURCE_LABELS: Record<SourceFilter, string> = {
  all: "All sources",
  api: "REST API",
  mcp: "MCP",
  app: "hypequery app",
  "cloud-chat": "App chat",
  "embedded-chat": "Embedded chat",
};

const STATUS_FILTERS = ["all", ...REQUEST_LOG_STATUSES] as const;
const CACHE_FILTERS = ["all", ...REQUEST_LOG_CACHE_STATUSES] as const;
const SOURCE_FILTERS = ["all", ...REQUEST_LOG_SOURCES, ...ASSISTANT_LOG_SURFACES] as const;
const REASON_FILTERS = ["all", ...REQUEST_LOG_REASON_FILTERS] as const;

type FilterOption = { readonly value: string; readonly label: ReactNode };

function optionsOf<T extends string>(values: readonly T[], label: (value: T) => ReactNode) {
  return values.map((value) => ({ value, label: label(value) }));
}

/** One of the toolbar's filter selects: a compact trigger named by `label`. */
function FilterSelect({
  label,
  className,
  value,
  options,
  onChange,
}: {
  label: string;
  /** The trigger's width. */
  className: string;
  value: string;
  options: readonly FilterOption[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        className={cn(
          "h-8 border-border px-2.5 text-base text-muted-foreground shadow-none",
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One select value per target: `all`, `published` or `draft:<id>`. */
function targetValue(target: RequestLogTarget) {
  return target.kind === "draft" ? `draft:${target.draftId}` : target.kind;
}

function readFilter<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value && allowed.includes(value as T) ? (value as T) : fallback;
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 px-4 py-3.5">
      <p className="text-base font-medium text-muted-foreground">{label}</p>
      <div className="mt-1.5 flex items-baseline gap-2">
        <p className="text-xl font-semibold">{value}</p>
        {detail ? <span className="text-base text-muted-foreground">{detail}</span> : null}
      </div>
    </div>
  );
}

export function RequestLogWorkspace({
  overview,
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
  overview: RequestLogOverview;
  /** Set when the source filter picks the app or embedded chat. */
  assistantOverview?: AssistantLogOverview | null;
  initialFilters: {
    readonly query: string;
    readonly timeRange: TimeRange;
    readonly status: StatusFilter;
    readonly cache: CacheFilter;
    readonly source: SourceFilter;
    readonly reason?: ReasonFilter;
  };
  targetFilter: {
    readonly selected: RequestLogTarget;
    /** False when `?draft=` names no draft of this project. */
    readonly draftFound: boolean;
    readonly drafts: readonly { readonly id: string; readonly name: string }[];
  };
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
  const [query, setQuery] = useState(initialFilters.query);
  const [selected, setSelected] = useState<RequestLogEntry | null>(linkedRequest?.entry ?? null);
  const [selectedTurn, setSelectedTurn] = useState<AssistantLogEntry | null>(null);
  const committedQuery = searchParams.get("q") ?? initialFilters.query;
  const timeRange = readFilter(
    searchParams.get("range"),
    REQUEST_LOG_RANGES,
    initialFilters.timeRange,
  );
  const statusFilter = readFilter(
    searchParams.get("status"),
    STATUS_FILTERS,
    initialFilters.status,
  );
  const cacheFilter = readFilter(searchParams.get("cache"), CACHE_FILTERS, initialFilters.cache);
  const sourceFilter = readFilter(
    searchParams.get("source"),
    SOURCE_FILTERS,
    initialFilters.source,
  );
  const reasonFilter = readFilter<ReasonFilter>(
    searchParams.get("reason"),
    REASON_FILTERS,
    initialFilters.reason ?? "all",
  );
  const selectedTarget = targetValue(targetFilter.selected);
  const draftNames = useMemo(
    () => new Map(targetFilter.drafts.map((draft) => [draft.id, draft.name])),
    [targetFilter.drafts],
  );

  const [previousCommittedQuery, setPreviousCommittedQuery] = useState(initialFilters.query);
  if (previousCommittedQuery !== committedQuery) {
    setPreviousCommittedQuery(committedQuery);
    setQuery(committedQuery);
  }

  // The server applies filters before pagination. Filtering this page again
  // would hide valid results and make unsent search text change the list.
  const filtered = overview.entries;
  const shown = assistantOverview ?? overview;
  const summary = shown.summary;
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
  const emptyMessage = assistantOverview
    ? assistantOverview.entries.length > 0
      ? "No assistant turns match these filters."
      : "Assistant turns will appear here after the first chat message."
    : getEmptyMessage({
        hasEntries: overview.entries.length > 0,
        hasActiveDeployment,
        connectionConfigured,
        canDeploy,
        target,
      });
  const pageTokens = assistantOverview?.entries.reduce(
    (total, entry) => total + entry.inputTokens + entry.outputTokens,
    0,
  );

  function updateFilter(name: string, value: string) {
    const next = withoutCursor();
    if (!value || value === "all") next.delete(name);
    else next.set(name, value);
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

  const targetOptions: FilterOption[] = [
    { value: "all", label: "Published and drafts" },
    { value: "published", label: "Published" },
    ...targetFilter.drafts.map((draft) => ({
      value: `draft:${draft.id}`,
      label: <span className="font-mono">{draft.name}</span>,
    })),
    ...(targetFilter.selected.kind === "draft" && !targetFilter.draftFound
      ? [{ value: selectedTarget, label: "Draft not found" }]
      : []),
  ];

  return (
    <div className="min-h-full bg-background">
      {!connectionConfigured ? (
        <LiveDataNotice canConfigure={canConfigure} className="mb-3 mt-3" />
      ) : null}
      <section
        aria-label="Request summary"
        className="grid divide-y divide-border border-b border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-5"
      >
        <Metric
          label={assistantOverview ? "Turns" : "Requests"}
          value={summary.requestCount.toLocaleString()}
          detail={`${timeRange} · this page`}
        />
        <Metric label="Error rate" value={formatRate(summary.errorRate)} />
        <Metric label="P50 latency" value={formatDuration(summary.p50DurationMs)} />
        <Metric label="P95 latency" value={formatDuration(summary.p95DurationMs)} />
        {pageTokens !== undefined ? (
          <Metric label="Tokens" value={formatTokens(pageTokens)} detail="input + output" />
        ) : (
          <Metric
            label="Cache hit rate"
            value={formatRate(summary.cacheHitRate)}
            detail={summary.cacheHitRate === null ? "not enabled" : undefined}
          />
        )}
      </section>

      {targetFilter.selected.kind === "draft" && !targetFilter.draftFound ? (
        <ErrorNotice message="Draft not found in this project." className="mx-3 mt-3" />
      ) : null}
      {linkedRequest && !linkedRequest.entry && searchParams.has(REQUEST_LOG_PARAM) ? (
        <InlineNotice className="mx-3 mt-3">{linkedRequest.notFoundMessage}</InlineNotice>
      ) : null}
      {breakingWarning ? <DraftBreakingWarning warning={breakingWarning} /> : null}
      {tenantActivity}

      <div className="mt-3 flex flex-col gap-2 px-3 lg:flex-row lg:items-center">
        <form
          className="min-w-0 flex-1 lg:max-w-sm"
          onSubmit={(event) => {
            event.preventDefault();
            // A pasted request ID opens that request, however old within retention.
            const requestId = parseRequestId(query);
            if (requestId) {
              const next = withoutCursor();
              next.set(REQUEST_LOG_PARAM, requestId);
              router.push(`${pathname}?${next.toString()}`);
            } else updateFilter("q", query.trim());
          }}
        >
          <SearchInput
            aria-label="Search request logs"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search dataset, outcome, or paste a request ID…"
            className="h-8"
          />
        </form>

        <div className="flex min-w-0 flex-wrap items-center gap-2 lg:ml-auto">
          <FilterSelect
            label="Filter by status"
            className="w-32"
            value={statusFilter}
            options={optionsOf(STATUS_FILTERS, (status) => STATUS_LABELS[status])}
            onChange={(value) => updateFilter("status", value)}
          />
          <FilterSelect
            label="Filter by cache outcome"
            className="w-36"
            value={cacheFilter}
            options={optionsOf(CACHE_FILTERS, (cache) => CACHE_LABELS[cache])}
            onChange={(value) => updateFilter("cache", value)}
          />
          <FilterSelect
            label="Filter by Published or draft"
            className="w-40"
            value={selectedTarget}
            options={targetOptions}
            onChange={updateTarget}
          />
          <FilterSelect
            label="Filter by source"
            className="w-32"
            value={sourceFilter}
            options={optionsOf(SOURCE_FILTERS, (source) => SOURCE_LABELS[source])}
            onChange={(value) => updateFilter("source", value)}
          />
          <FilterSelect
            label="Filter by refusal reason"
            className="w-40"
            value={reasonFilter}
            options={optionsOf(REASON_FILTERS, reasonLabel)}
            onChange={(value) => updateFilter("reason", value)}
          />
          <Tabs
            value={timeRange}
            onValueChange={(value) => {
              updateFilter("range", value);
            }}
          >
            <TabsList
              aria-label="Time range"
              className="rounded-md border border-border bg-card p-0.5"
            >
              {REQUEST_LOG_RANGES.map((range) => (
                <TabsTrigger
                  key={range}
                  value={range}
                  className="m-0 h-6 rounded border-0 px-2 py-0 text-base data-[state=active]:bg-muted"
                >
                  {range}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </div>

      <div
        aria-busy={filtering || undefined}
        className={cn("mt-3 transition-opacity", filtering && "opacity-60")}
      >
        {/* Both views page on the server, the assistant's turns as well as requests. */}
        {assistantOverview ? (
          <DataTable
            columns={columns.turns}
            data={[...assistantOverview.entries]}
            ariaLabel="Assistant turns"
            emptyMessage={emptyMessage}
            pagination={{
              label: `${shown.entries.length} ${shown.entries.length === 1 ? "assistant turn" : "assistant turns"} on this page`,
              hasPrevious: hasPreviousCursorPage(searchParams),
              hasNext: Boolean(shown.nextCursor),
              onPageChange: changePage,
            }}
          />
        ) : (
          <DataTable
            columns={columns.requests}
            data={[...filtered]}
            ariaLabel="Request logs"
            emptyMessage={emptyMessage}
            pagination={{
              label: `${filtered.length} requests on this page`,
              hasPrevious: hasPreviousCursorPage(searchParams),
              hasNext: Boolean(shown.nextCursor),
              onPageChange: changePage,
            }}
          />
        )}
      </div>

      <p className="mt-2 px-3 pb-3 text-xs text-muted-foreground">
        {shown.retentionDays}-day history
      </p>

      {selected ? (
        <RequestDetail
          entry={selected}
          canViewRequestBodies={canViewRequestBodies}
          onClose={closeRequest}
        />
      ) : null}
      {selectedTurn ? (
        <AssistantRequestDetail entry={selectedTurn} onClose={() => setSelectedTurn(null)} />
      ) : null}
    </div>
  );
}

function getEmptyMessage({
  hasEntries,
  hasActiveDeployment,
  connectionConfigured,
  canDeploy,
  target,
}: {
  hasEntries: boolean;
  hasActiveDeployment: boolean;
  connectionConfigured: boolean;
  canDeploy: boolean;
  target: GitHubActionsDeploymentTarget;
}): ReactNode {
  if (hasEntries) return "No requests match these filters.";
  if (!hasActiveDeployment) {
    return (
      <EmptyReleaseState icon={ScrollText} target={target} canDeploy={canDeploy} className="py-2" />
    );
  }
  if (!connectionConfigured) return "Connect ClickHouse to execute APIs and collect request logs.";
  return "Gateway requests will appear here after your first API call.";
}
