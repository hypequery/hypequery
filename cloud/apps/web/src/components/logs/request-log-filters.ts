import type { ReactNode } from "react";
import { REFUSAL_REASONS } from "@/lib/request-logs/access-refusals";
import {
  ASSISTANT_LOG_SURFACES,
  type AssistantLogSurface,
} from "@/lib/request-logs/assistant-model";
import type { GatewayCacheStatus } from "@/lib/request-logs/model";
import {
  REQUEST_LOG_CACHE_STATUSES,
  REQUEST_LOG_REASON_FILTERS,
  REQUEST_LOG_SOURCES,
  REQUEST_LOG_STATUSES,
  type RequestLogRange,
  type RequestLogReasonFilter,
  type RequestLogSource,
  type RequestLogTarget,
} from "@/lib/request-logs/query";
import { ASSISTANT_SURFACE_LABELS } from "./assistant-log-columns";

type StatusFilter = "all" | (typeof REQUEST_LOG_STATUSES)[number];
type CacheFilter = "all" | GatewayCacheStatus;
type SourceFilter = "all" | RequestLogSource | AssistantLogSurface;
type ReasonFilter = "all" | RequestLogReasonFilter;

/** What the address filters Logs by, "all" where it doesn't. */
export type RequestLogFilters = {
  readonly query: string;
  readonly timeRange: RequestLogRange;
  readonly status: StatusFilter;
  readonly cache: CacheFilter;
  readonly source: SourceFilter;
  readonly reason?: ReasonFilter;
};

/** The Published or draft filter: what is picked, and the drafts to pick from. */
export type RequestLogTargetFilter = {
  readonly selected: RequestLogTarget;
  /** False when `?draft=` names no draft of this project. */
  readonly draftFound: boolean;
  readonly drafts: readonly { readonly id: string; readonly name: string }[];
};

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
  ...ASSISTANT_SURFACE_LABELS,
};

const STATUS_FILTERS = ["all", ...REQUEST_LOG_STATUSES] as const;
const CACHE_FILTERS = ["all", ...REQUEST_LOG_CACHE_STATUSES] as const;
const SOURCE_FILTERS = ["all", ...REQUEST_LOG_SOURCES, ...ASSISTANT_LOG_SURFACES] as const;
const REASON_FILTERS = ["all", ...REQUEST_LOG_REASON_FILTERS] as const;

export type FilterOption = { readonly value: string; readonly label: ReactNode };

function optionsOf<T extends string>(values: readonly T[], label: (value: T) => string) {
  return values.map((value): FilterOption => ({ value, label: label(value) }));
}

export const STATUS_OPTIONS = optionsOf(STATUS_FILTERS, (status) => STATUS_LABELS[status]);
export const CACHE_OPTIONS = optionsOf(CACHE_FILTERS, (cache) => CACHE_LABELS[cache]);
export const SOURCE_OPTIONS = optionsOf(SOURCE_FILTERS, (source) => SOURCE_LABELS[source]);
export const REASON_OPTIONS = optionsOf(REASON_FILTERS, reasonLabel);

/** One select value per target: `all`, `published` or `draft:<id>`. */
export function targetValue(target: RequestLogTarget) {
  return target.kind === "draft" ? `draft:${target.draftId}` : target.kind;
}

function readFilter<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value && allowed.includes(value as T) ? (value as T) : fallback;
}

/** The filters the address names, else those the page was opened with. */
export function readFilters(
  search: Pick<URLSearchParams, "get">,
  initial: RequestLogFilters,
  ranges: readonly RequestLogRange[],
): Required<RequestLogFilters> {
  return {
    query: search.get("q") ?? initial.query,
    timeRange: readFilter(search.get("range"), ranges, initial.timeRange),
    status: readFilter(search.get("status"), STATUS_FILTERS, initial.status),
    cache: readFilter(search.get("cache"), CACHE_FILTERS, initial.cache),
    source: readFilter(search.get("source"), SOURCE_FILTERS, initial.source),
    reason: readFilter<ReasonFilter>(search.get("reason"), REASON_FILTERS, initial.reason ?? "all"),
  };
}

/** Filters only data requests have: an assistant turn has no cache outcome or refusal reason. */
export const REQUEST_ONLY_FILTERS = ["cache", "reason"] as const;

/** Whether a source is a chat, which lists assistant turns instead of data requests. */
export const isAssistantSource = (source: string) =>
  ASSISTANT_LOG_SURFACES.some((surface) => surface === source);

const NARROWING = ["q", "status", "draft", "target", "tenant", "user", "cursor"];

/**
 * Whether the address narrows the list further than its time range. For
 * assistant turns `source` is what shows them, and the request-only filters
 * don't apply.
 */
export const isNarrowed = (search: Pick<URLSearchParams, "has">, assistant: boolean) =>
  [...NARROWING, ...(assistant ? [] : ["source", ...REQUEST_ONLY_FILTERS])].some((name) =>
    search.has(name),
  );
