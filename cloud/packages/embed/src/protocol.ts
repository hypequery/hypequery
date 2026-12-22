/**
 * The wire shapes embedded chat speaks (decision 0015 §8).
 * They mirror what the app gateway returns; nothing here executes.
 */

export const EMBED_PROTOCOL_VERSION = 2;

// Chart specs live with the charts (`../charts`); the protocol carries them as they are.
import type { ChartSpec, ValueFormat } from "./charts/types";
// The dashboard document is the one the app's dashboards store too.
import type { DateRange } from "./ui/dashboard/lib/date-range";
import type { DashboardDocument, DashboardTile, QueryTransform } from "./ui/dashboard/lib/document";
import type { SharedFilter } from "./ui/dashboard/lib/tile-query";
import type { DashboardDatasetFields } from "./ui/dashboard/lib/field-catalog";
import type { DashboardDatasetFilters } from "./ui/dashboard/lib/filter-catalog";
import type { BrokenTile } from "./ui/dashboard/lib/record";
import type { EventAnswer } from "./ui/dashboard/lib/event-tile";
export type { DashboardDocument, DashboardTile, BrokenTile, DateRange, SharedFilter };
export type { DashboardCompare } from "./ui/dashboard/lib/document";
export type { TileResult } from "./ui/dashboard/lib/tile-result";
export type {
  AxisOptions,
  ChartDisplay,
  ChartSpec,
  ChartType,
  ColumnRule,
  PreviousColumn,
  ReferenceLine,
  TableOptions,
  Tone,
  ValueFormat,
} from "./charts/types";

/** A dataset query in the REST request shape. */
export type DatasetQuery = {
  readonly dimensions?: readonly string[];
  readonly measures?: readonly string[];
  readonly filters?: readonly unknown[];
  readonly having?: readonly (
    | {
        readonly measure: string;
        readonly operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
        readonly value: number;
      }
    | {
        readonly measure: string;
        readonly operator: "between";
        readonly value: readonly [number, number];
      }
    | {
        readonly measure: string;
        readonly operator: "in" | "notIn";
        readonly value: readonly number[];
      }
  )[];
  readonly orderBy?: readonly { readonly field: string; readonly direction: "asc" | "desc" }[];
  readonly by?: "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year";
  readonly timezone?: string;
  readonly limit?: number;
  /** Named segments of the dataset (contract 3), AND-ed with the filters. */
  readonly segments?: TileQuery["segments"];
  /** The time axis for `by`: the dataset's time field or an alternate (contract 3). */
  readonly timeKey?: TileQuery["timeKey"];
  /** Every `by` period of the range, empty ones included. */
  readonly fill?: TileQuery["fill"];
  /** Query-scoped calculations (RFC 0026), computed by the semantic layer. */
  readonly calculations?: TileQuery["calculations"];
  /** The first `n` rows of each group, in `orderBy` order. */
  readonly limitBy?: TileQuery["limitBy"];
  /** The top `n` values of a dimension, with the rest as one row. */
  readonly other?: TileQuery["other"];
  /** Deterministic calculations applied to the returned rows, in order. */
  readonly transforms?: readonly QueryTransform[];
};

type TileQuery = DashboardTile["query"];

export type FilterOperator =
  "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "between" | "like";

export type Scalar = string | number | boolean | null;

/**
 * A literal as the protocol carries it: a scalar, or a tagged list for `in`,
 * `notIn` and `between`.
 */
export type QueryLiteral =
  | Scalar
  | {
      readonly $hypequery: {
        readonly type: "array";
        readonly version: 1;
        readonly values: readonly Scalar[];
      };
    };

/** The one filter shape a dataset query takes: a declared filter compared with a literal. */
export type QueryFilter = {
  readonly kind: "comparison";
  readonly operator: FilterOperator;
  readonly left: { readonly kind: "reference"; readonly name: string };
  readonly right: { readonly kind: "literal"; readonly value: QueryLiteral };
};

export type Answer = {
  readonly answerId: string;
  readonly title: string;
  readonly dataset: string;
  readonly query: DatasetQuery;
  readonly chart: ChartSpec;
  /**
   * AN-V3: a funnel or retention answer (`event-answer-card.tsx`). The card
   * runs this operation on the dataset's events route; `query` is then empty.
   */
  readonly event?: EventAnswer;
  /**
   * The app request the assistant's numbers came from (its
   * `X-Hypequery-Request-Id`), for support to look up. Present on answers
   * streamed in a turn and on answers reloaded from a stored thread; the
   * card's own query has its own, which the card shows.
   */
  readonly requestId?: string;
  /**
   * Changed from what the assistant answered by the host (the app's Change, or a
   * reading switched under the card): the card says "· Edited".
   */
  readonly edited?: boolean;
};

/**
 * Why a query the assistant ran failed, as the gateway said: the
 * semantic category, the stable code and the request, so the failure can be
 * matched in request logs or quoted to support. Each is absent when the
 * gateway didn't say.
 */
export type QueryFailure = {
  readonly category?: string;
  readonly code?: string;
  readonly requestId?: string;
};

/** What the end user may query, from `GET /embed/catalog` (permission set applied). */
export type CatalogDimension = {
  readonly name: string;
  readonly label?: string;
  readonly type: string;
  readonly groupable: boolean;
  readonly filterable: boolean;
  /** A date or timestamp. */
  readonly time: boolean;
};

export type CatalogMeasure = {
  readonly name: string;
  readonly label?: string;
  readonly format?: ValueFormat;
  /** Sums and counts: their values add up, so they may be stacked. */
  readonly additive: boolean;
};

export type CatalogFilter = {
  readonly name: string;
  readonly label?: string;
  readonly type: string;
  readonly operators: readonly FilterOperator[];
};

export type CatalogDataset = {
  readonly name: string;
  readonly description: string;
  /** The dataset's time field, which time grains group by; null without one. */
  readonly timeDimension: string | null;
  readonly dimensions: readonly CatalogDimension[];
  readonly measures: readonly CatalogMeasure[];
  readonly filters: readonly CatalogFilter[];
};

export type EmbedCatalog = {
  readonly datasets: readonly CatalogDataset[];
  /**
   * The same datasets as the dashboard tile editor and filter bar take them:
   *fields by label with formats, and the filters each dataset
   * offers. Absent from servers that predate it.
   */
  readonly dashboard?: {
    readonly fields: readonly DashboardDatasetFields[];
    readonly filters: readonly DashboardDatasetFilters[];
  };
  /** The end user's permission set: what the embed may show and offer. */
  readonly permissions: {
    readonly starterPrompts: readonly string[];
    readonly allowExport: boolean;
    readonly showQuery: boolean;
  };
};

/** The relative date ranges a dashboard takes, e.g. `last-30-days`. */
export type DateRangePreset = Extract<DateRange, { preset: string }>["preset"];

export type DashboardSummary = {
  readonly id: string;
  readonly title: string;
  readonly tileCount: number;
  /** Each tile's chart type, in order, for the Library card's sketch. */
  readonly tileTypes?: readonly string[];
  readonly updatedAt: string;
  readonly revision?: number;
  /** In the shared list: whether the end user owns it. */
  readonly mine?: boolean;
  /** Whether it is shared in the tenant (every dashboard in the shared list is). */
  readonly shared?: boolean;
};

export type Dashboard = {
  readonly id: string;
  readonly title: string;
  readonly document: DashboardDocument;
  readonly revision: number;
  readonly updatedAt: string;
  /** "viewer" for a dashboard someone else shared in the tenant: read-only. */
  readonly access?: "owner" | "viewer";
  readonly sharedAt?: string | null;
  readonly brokenTiles: readonly BrokenTile[];
  /** Shared filters no tile's dataset declares any more. */
  readonly brokenFilters: readonly string[];
};

export type DashboardVersion = {
  readonly revision: number;
  readonly author: "user" | "assistant";
  readonly createdAt: string;
};

/** The assistant created or changed one of the end user's dashboards. */
export type DashboardChange = {
  readonly action: "created" | "updated";
  readonly dashboardId: string;
  readonly title: string;
};

export type ThreadItem =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string }
  | ({ readonly kind: "answer" } & Answer)
  | ({ readonly kind: "dashboard" } & DashboardChange)
  /** A query the assistant ran that failed, and why. */
  | {
      readonly kind: "step";
      readonly label: string;
      readonly ok: boolean;
      readonly failure?: QueryFailure;
    };

export type ThreadSummary = {
  readonly id: string;
  readonly title: string;
  readonly lastActivityAt: string;
};

/**
 * The end user's messages today: their own count against their
 * permission set's limit, when both reset (midnight UTC), and whether their
 * tenant's shared limit is spent.
 */
export type MessageUsage = {
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly resetsAt: string;
  readonly tenantExhausted: boolean;
};

/**
 * Why a turn ended: stored (`done`), failed (`error`, after an error line
 * saying why), stopped by Stop (`stopped`), or out of time (`timeout`).
 */
export type TurnEndReason = "done" | "error" | "stopped" | "timeout";

/**
 * One line of a streamed assistant turn. `end` is the last line, exactly once,
 * from servers that send it; it adds to v1 without changing it: `done` and
 * `error` mean what they did, a client that predates `end` skips it as an
 * unknown line, and a stream that closes is also treated as the end.
 */
export type TurnEvent =
  | { readonly type: "activity"; readonly label: string }
  | { readonly type: "text"; readonly delta: string }
  | ({ readonly type: "answer"; readonly rowCount: number } & Answer)
  | ({ readonly type: "dashboard"; readonly revision: number } & DashboardChange)
  /** A query the assistant ran failed, and why. */
  | {
      readonly type: "step";
      readonly label: string;
      readonly ok: boolean;
      readonly failure?: QueryFailure;
    }
  | { readonly type: "notice"; readonly message: string }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "done" }
  | { readonly type: "end"; readonly reason: TurnEndReason };

/** Whether a line is a turn's last, `end`, with a reason this client knows. */
export const isTurnEnd = (event: {
  readonly type: string;
}): event is Extract<TurnEvent, { type: "end" }> =>
  event.type === "end" &&
  ["done", "error", "stopped", "timeout"].includes(
    (event as { reason?: unknown }).reason as string,
  );

export type Row = Readonly<Record<string, unknown>>;

/**
 * Events an embed reports to its host page. Payloads carry the
 * query and counts, never result rows: a host that needs data fetches it.
 */
export type HostEvent =
  | {
      readonly type: "answer";
      readonly threadId: string;
      readonly answer: Answer;
      readonly rowCount: number;
    }
  | { readonly type: "dashboardSaved"; readonly dashboardId: string; readonly revision: number }
  | { readonly type: "error"; readonly code: string; readonly message: string }
  | {
      readonly type: "usageLimit";
      readonly message: string;
      /** Which limit refused; absent from an older server. */
      readonly limit?: EmbedUsageLimit;
      /** When the limit's UTC day or month starts again, if the server said. */
      readonly retryAfterSeconds?: number;
    };

/** The code every embedded chat limit refuses with (`429`). */
export const EMBED_USAGE_LIMIT_CODE = "HQ_CLOUD_EMBED_USAGE_LIMIT";

/**
 * Which embedded chat limit refused a message: the end user's or the
 * tenant's daily messages, or the tenant's or organization's monthly tokens.
 */
export type EmbedUsageLimit =
  "user-messages" | "tenant-messages" | "tenant-tokens" | "organization-tokens";

const USAGE_LIMITS: ReadonlySet<string> = new Set<EmbedUsageLimit>([
  "user-messages",
  "tenant-messages",
  "tenant-tokens",
  "organization-tokens",
]);

/**
 * The `usageLimit` host event for a refused embed API response, or null when
 * the response is not a usage-limit refusal. The server's `message` is shown
 * as is; `limit` and `Retry-After` let a host say more, or nothing.
 */
export function usageLimitEvent(
  status: number,
  body: unknown,
  retryAfter?: string | null,
): Extract<HostEvent, { type: "usageLimit" }> | null {
  if (status !== 429 || typeof body !== "object" || body === null) return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return null;
  const { code, message, limit } = error as Record<string, unknown>;
  if (code !== EMBED_USAGE_LIMIT_CODE || typeof message !== "string") return null;
  const seconds = Number(retryAfter);
  return {
    type: "usageLimit",
    message,
    ...(typeof limit === "string" && USAGE_LIMITS.has(limit)
      ? { limit: limit as EmbedUsageLimit }
      : {}),
    ...(retryAfter && Number.isSafeInteger(seconds) && seconds > 0
      ? { retryAfterSeconds: seconds }
      : {}),
  };
}

/** What a refused request said beyond its code and message. */
export type EmbedErrorInfo = {
  /** Which usage limit refused, for `HQ_CLOUD_EMBED_USAGE_LIMIT`. */
  readonly limit?: EmbedUsageLimit;
  /**
   * `Retry-After`: seconds until the limit's UTC day or month starts again,
   * or, for a busy refusal, until it is worth asking again.
   */
  readonly retryAfterSeconds?: number;
  /** The request's id, to find it in the project's request log. */
  readonly requestId?: string;
  /** What to do about it, when the server says (decision 0019 §6). */
  readonly hint?: string;
  /**
   * A 429 because no gateway slot was free, not a rate or quota: another try
   * soon may run. A dashboard tile asks again (`retryWhenBusy`).
   */
  readonly busy?: true;
};

export class EmbedRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly info: EmbedErrorInfo = {},
  ) {
    super(message);
    this.name = "EmbedRequestError";
  }

  /** The response's `X-Hypequery-Request-Id`, when it had one; an answer card shows it. */
  get requestId(): string | undefined {
    return this.info.requestId;
  }

  /** The gateway was busy, so another try soon may run (`EmbedErrorInfo.busy`). */
  get busy(): boolean {
    return this.info.busy === true;
  }

  get retryAfterSeconds(): number | undefined {
    return this.info.retryAfterSeconds;
  }
}

/**
 * The error for a refused embed API response: the server's code and message
 * (or `fallback`), the usage limit and `Retry-After` when it is one, and the
 * request id and hint when the server sent them.
 */
export function embedRequestError(
  response: Pick<Response, "status" | "headers">,
  body: unknown,
  fallback: string,
): EmbedRequestError {
  const error =
    typeof body === "object" && body !== null
      ? ((body as { error?: unknown }).error as Record<string, unknown> | undefined)
      : undefined;
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const limit = usageLimitEvent(response.status, body, response.headers.get("retry-after"));
  const requestId = text(error?.requestId) ?? response.headers.get("x-hypequery-request-id");
  const hint = text(error?.hint);
  const busy = response.status === 429 && error?.busy === true;
  const wait = Number(response.headers.get("retry-after"));
  const retryAfterSeconds =
    limit?.retryAfterSeconds ?? (busy && Number.isFinite(wait) && wait > 0 ? wait : undefined);
  return new EmbedRequestError(
    response.status,
    text(error?.code) ?? "HQ_EMBED_REQUEST_FAILED",
    text(error?.message) ?? fallback,
    {
      ...(limit?.limit ? { limit: limit.limit } : {}),
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
      ...(requestId ? { requestId } : {}),
      ...(hint ? { hint } : {}),
      ...(busy ? { busy: true as const } : {}),
    },
  );
}
