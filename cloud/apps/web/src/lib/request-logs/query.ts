import { TENANT_ID } from "@/lib/id-patterns";
import type { GatewayCacheStatus } from "./model";
import { REQUEST_LOG_OUTCOME_CATEGORIES, type RequestLogOutcomeCategory } from "./outcome";
import { decodeRequestLogCursor } from "./cursor";
import { ASSISTANT_LOG_SURFACES } from "./assistant-model";
import {
  ACCESS_REFUSAL_CODES,
  LIMIT_REFUSAL_CODES,
  type AccessRefusalCode,
  type LimitRefusalCode,
} from "./access-refusals";

/**
 * Why requests were refused: `refused` is every request refused
 * before it reached a dataset; a code is one documented reason.
 */
export type RequestLogReasonFilter = "refused" | AccessRefusalCode | LimitRefusalCode;
export const REQUEST_LOG_REASON_FILTERS: readonly RequestLogReasonFilter[] = [
  "refused",
  ...ACCESS_REFUSAL_CODES,
  ...LIMIT_REFUSAL_CODES,
];

type SearchParams = Record<string, string | string[] | undefined>;

const DRAFT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The tenant key format the gateway accepts. */
/** An end user's pseudonym: never a subject, which the log doesn't hold. */
const SUBJECT_HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Which model served the request. Drafts are served on their staging
 * URL against their project, so their rows share its project and
 * carry the draft ID; Published rows have none.
 */
export type RequestLogTarget =
  | { readonly kind: "all" }
  | { readonly kind: "published" }
  | { readonly kind: "draft"; readonly draftId: string };

/**
 * Who sent the request, from what the recorder stores:
 * - `api`: an API key over REST, including embed tokens, which are logged as
 * their minting key and so are not told apart here.
 * - `mcp`: any MCP client, by API key or by a member's OAuth grant.
 * - `app`: a signed-in member's session over REST (the app itself).
 */
export const REQUEST_LOG_SOURCES = ["api", "mcp", "app"] as const;
export type RequestLogSource = (typeof REQUEST_LOG_SOURCES)[number];

/** The filter values Logs accepts; the workspace's selects offer these. */
export type RequestLogRange = "1h" | "24h" | `${number}d`;
const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const DAY_RANGES = [7, 30, 90] as const;

/** The time ranges Logs offers: the usual ones, then the whole of what is kept. */
export function requestLogRanges(retentionDays: number): readonly RequestLogRange[] {
  const shorter = DAY_RANGES.filter((days) => days < retentionDays);
  return [
    "1h",
    "24h",
    ...shorter.map((days) => `${days}d` as const),
    ...(retentionDays > 1 ? [`${retentionDays}d` as const] : []),
  ];
}

/** `?range=`: an hour, a day or a number of days, no further back than what is kept. */
function parseRange(value: string | undefined, retentionDays: number) {
  if (value === "1h") return { range: value, duration: HOUR_MS } as const;
  const asked = /^[1-9]\d{0,2}d$/.test(value ?? "") ? Number.parseInt(value!, 10) : 1;
  const days = Math.min(asked, retentionDays);
  return {
    range: days === 1 ? "24h" : `${days}d`,
    duration: days * DAY_MS,
  } satisfies { range: RequestLogRange; duration: number };
}

export const REQUEST_LOG_STATUSES = ["success", "error"] as const;
export const REQUEST_LOG_CACHE_STATUSES = [
  "hit",
  "miss",
  "bypass",
  "not-applicable",
] as const satisfies readonly GatewayCacheStatus[];

function scalar(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

function member<T extends string>(value: string | undefined, values: readonly T[]): T | undefined {
  return values.find((candidate) => candidate === value);
}

/**
 * `?draft=` is the shell's own draft selection, so a draft picked in the
 * switcher (and carried through navigation) filters Logs to that draft.
 * Without it, `?target=published` keeps only Published traffic.
 */
export function parseRequestLogTarget(params: SearchParams): RequestLogTarget {
  const draftId = scalar(params.draft)?.trim().toLowerCase();
  if (draftId && DRAFT_ID_PATTERN.test(draftId)) return { kind: "draft", draftId };
  return scalar(params.target) === "published" ? { kind: "published" } : { kind: "all" };
}

/** `retentionDays` is how long the organisation keeps request logs: no range goes past it. */
export function parseRequestLogQuery(
  params: SearchParams,
  retentionDays: number,
  now = new Date(),
) {
  const { range, duration } = parseRange(scalar(params.range), retentionDays);
  const search = scalar(params.q)?.trim().slice(0, 128) || undefined;
  const datasetName = scalar(params.dataset)?.trim().slice(0, 128) || undefined;
  const tenantId = scalar(params.tenant)?.trim();
  const endUser = scalar(params.user)?.trim().toLowerCase();

  return Object.freeze({
    range,
    since: new Date(now.getTime() - duration),
    status: member(scalar(params.status), REQUEST_LOG_STATUSES),
    transport: member(scalar(params.transport), ["rest", "mcp"] as const),
    source: member(scalar(params.source), REQUEST_LOG_SOURCES),
    /** `?source=cloud-chat|embedded-chat`: assistant turns instead of data requests. */
    assistantSurface: member(scalar(params.source), ASSISTANT_LOG_SURFACES),
    target: parseRequestLogTarget(params),
    cacheStatus: member(scalar(params.cache), REQUEST_LOG_CACHE_STATUSES),
    outcomeCategory: member(scalar(params.outcome), REQUEST_LOG_OUTCOME_CATEGORIES) as
      RequestLogOutcomeCategory | undefined,
    reason: member(scalar(params.reason), REQUEST_LOG_REASON_FILTERS),
    datasetName,
    tenantId: tenantId && TENANT_ID.test(tenantId) ? tenantId : undefined,
    endUserSubjectHash: endUser && SUBJECT_HASH_PATTERN.test(endUser) ? endUser : undefined,
    search,
    cursor: decodeRequestLogCursor(scalar(params.cursor)),
  });
}
