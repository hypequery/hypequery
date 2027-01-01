import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolSemanticInvocationFailureCategory,
} from "@hypequery/protocol";
import { chooseChart, type DatasetShape } from "./chart-rules";
import { assistantChartSchema, chartHintProblems } from "./chart-hint";
import { CHART_TYPES, chartSpecSchema, tileQuerySchema, type ChartSpec } from "./document";
import { forModel, issuesForModel } from "@/lib/chat/model-text";
import { parseRequestId } from "@/lib/request-logs/request-id";
import type { QueryFailure } from "@hypequery/embed/internal/protocol";
import type { EventAnalysis } from "@hypequery/embed/internal/dashboard-lib/event-tile";
import {
  applyQueryTransforms,
  firstRowsNote,
  transformedFromFirstRows,
  transformExecutionQuery,
} from "@hypequery/embed/internal/dashboard-lib/transforms";
import {
  DEFAULT_QUERY_FEATURES,
  queryProtocolIssues,
} from "@hypequery/embed/internal/dashboard-lib/query-protocol";
import type { QueryFeatures } from "./query-features";
import { queryLimitFailure } from "./query-limits";
import { queryFieldsFor, SERVED_GRAINS } from "@/lib/contracts";

/**
 * The `run_query` tool shared by the embedded chat and the Production
 * chat in the app: one read-only semantic query, shown as an answer card.
 * Running it is the caller's: each chat binds it to its own principal.
 */

/** Rows the model sees per query; the answer card re-runs the query for the full result. */
const MAX_ROWS_TO_MODEL = 50;
/** And at most this much of them, so a wide result can't swell the stored thread. */
const MAX_TOOL_RESULT_BYTES = 8 * 1024;

/** What running a query returned, as the gateway answered it. */
/** Where a result sits in the whole: its page, and whether more rows matched. */
export type ResultPage = {
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
};

export type QueryOutcome = (
  | {
      readonly ok: true;
      readonly rows: readonly Record<string, unknown>[];
      /** From the gateway's `meta.pagination`: when `hasMore`, these rows are a prefix. */
      readonly page?: ResultPage;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly message: string;
      readonly category?: ProtocolSemanticInvocationFailureCategory;
      readonly code?: string;
      readonly path?: string;
      readonly retryable?: boolean;
      readonly relist?: boolean;
      /** The gateway had no concurrency slot free (429): another try soon may run. */
      readonly busy?: true;
    }
) & {
  /** The gateway's request ID: the request-history row behind this answer. */
  readonly requestId?: string;
};

export type RunQuery = (dataset: string, query: unknown) => Promise<QueryOutcome>;

export type AnswerQuery = z.infer<typeof tileQuerySchema>;

/** An answer card: a semantic query and a chart. Its numbers come from running the query. */
export type Answer = {
  readonly answerId: string;
  readonly title: string;
  readonly dataset: string;
  readonly query: AnswerQuery;
  readonly chart: ChartSpec;
  /** AN-V3: a funnel or retention answer runs this operation; `query` is then empty. */
  readonly event?: EventAnalysis;
  /** The request the assistant's numbers came from, to find it in Logs. */
  readonly requestId?: string;
};

/**
 * What chat queries may carry, from the one table every surface reads
 * (`served-capabilities`): the query fields chat serves, plus the app's own
 * result transforms, and chat's grains.
 */
export const CHAT_QUERY_FIELDS: readonly string[] = [
  ...queryFieldsFor("chat", "serve"),
  "transforms",
];
export const CHAT_GRAINS = SERVED_GRAINS.chat;

/** A chat query: the tile query shape, held to what the chat surface serves. */
const chatQuerySchema = tileQuerySchema.superRefine((query, ctx) => {
  for (const field of Object.keys(query))
    if (!CHAT_QUERY_FIELDS.includes(field))
      ctx.addIssue({ code: "custom", path: [field], message: `${field} isn't served to chat.` });
  if (query.by && !(CHAT_GRAINS as readonly string[]).includes(query.by))
    ctx.addIssue({
      code: "custom",
      path: ["by"],
      message: `Group by ${CHAT_GRAINS.join(", ")}.`,
    });
});

/**
 * What one `run_query` call did, for the turn record: refused and
 * invalid calls included, with the rows it returned (held in memory by the
 * recorder for claim matching, never written to the record).
 */
export type QueryObservation = {
  readonly toolUseId: string;
  readonly display: "answer" | "inspect";
  /** Absent when the input didn't parse. */
  readonly dataset?: string;
  readonly title?: string;
  /** The query as run: after time dimensions are dropped for `by`. */
  readonly query?: AnswerQuery;
  /** The input was invalid: why, as the model was told. */
  readonly invalid?: string;
  readonly outcome?: QueryOutcome;
  readonly droppedDimensions?: readonly string[];
  readonly answer?: Answer;
  /** The model's reading of the question, as it sent it. */
  readonly interpretation?: unknown;
  /**
   * Whether the interpretation's candidate ids came from this turn's
   * resolve_question; set by the chat that knows them.
   */
  readonly interpretationCheck?: {
    readonly status: "valid" | "invalid" | "absent";
    readonly unknownCandidates?: readonly string[];
  };
  readonly durationMs: number;
};
export type QueryObserver = (observation: QueryObservation) => void;

const shortText = z.string().trim().max(400);

/**
 * How the model read the question: the resolver candidate it took
 * for each phrase, why when it wasn't the top one, what it assumed and where
 * from, and which query parts an earlier turn supplied. Optional for now; a
 * missing one is recorded as absent, and an unknown candidate id never
 * refuses the query.
 */
export const interpretationSchema = z
  .object({
    phrases: z
      .array(
        z
          .object({
            phrase: shortText,
            candidate: z.string().max(200).nullable(),
            reason: shortText.optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    assumptions: z
      .array(
        z
          .object({
            part: z.enum(["timeRange", "grain", "filter", "sort", "limit", "dataset", "measure"]),
            value: shortText,
            source: z.enum(["datasetDefault", "conventions", "model", "earlierTurn"]),
            turn: z.number().int().min(1).max(1000).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    carriedFrom: z
      .array(z.object({ part: shortText, turn: z.number().int().min(1).max(1000) }).strict())
      .max(20)
      .optional(),
  })
  .strict();
export type Interpretation = z.infer<typeof interpretationSchema>;

export const runQueryInputSchema = z
  .object({
    dataset: z.string().min(1).max(128),
    title: z.string().trim().min(1).max(120),
    display: z.enum(["answer", "inspect"]).default("answer"),
    query: chatQuerySchema,
    chart: assistantChartSchema.optional(),
    interpretation: interpretationSchema.optional(),
  })
  .strict();

/**
 * A run_query input stored in a thread's history, replayed as its card. The
 * chart takes every saved option (AN-V1); what it names is checked against
 * the query when the model sends it (`chartHintProblems`), not on replay, so
 * an older card still renders, the chart rules dropping what doesn't fit.
 */
export const storedRunQueryInputSchema = runQueryInputSchema.extend({
  chart: chartSpecSchema.partial().optional(),
});

/** The filter shapes the model sends, as the tool descriptions spell them out. */
export const FILTER_SHAPE_TEXT = {
  comparison:
    '{"kind":"comparison","operator":"eq","left":{"kind":"reference","name":"<filter>"},"right":{"kind":"literal","value":<value>}}',
  nullCheck:
    '{"kind":"comparison","operator":"isNotNull","left":{"kind":"reference","name":"<filter>"}}',
} as const;

/** Transforms the model is no longer offered: calculations and limitBy do it exactly. */
const DEPRECATED_TRANSFORMS = new Set(["compare", "topN"]);

/** One `orderBy` entry as the model sends it. */
export const ORDER_BY_ENTRY_SHAPE = {
  required: ["field", "direction"],
  properties: {
    field: { type: "string" },
    direction: { type: "string", enum: ["asc", "desc"] },
  },
} as const;

/**
 * The query the model sends (`tileQuerySchema`), as `run_query` describes
 * it; the analysis tools spread its properties into their tiles' queries.
 * Hand-written for the model, not generated from zod.
 */
export const QUERY_INPUT_SHAPE = {
  type: "object",
  additionalProperties: false,
  properties: {
    dimensions: { type: "array", items: { type: "string" } },
    measures: { type: "array", items: { type: "string" } },
    filters: {
      type: "array",
      items: { type: "object" },
      description:
        'AND-ed. Group with {"kind":"logical","operator":"or","operands":[f1,f2]} (and, or) or {"kind":"logical","operator":"not","operand":f}. Relative dates: operator "inDateRange", value e.g. "last 3 months", "this year", "year to date".',
    },
    segments: {
      type: "array",
      items: { type: "string" },
      description: "Named segments the dataset lists, AND-ed with filters.",
    },
    having: {
      type: "array",
      description:
        "Conditions on selected measures after grouping. Each item has measure, operator and numeric value; between and in/notIn take numeric arrays.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["measure", "operator", "value"],
        properties: {
          measure: { type: "string" },
          operator: {
            type: "string",
            enum: ["eq", "neq", "gt", "gte", "lt", "lte", "between", "in", "notIn"],
          },
          value: { anyOf: [{ type: "number" }, { type: "array", items: { type: "number" } }] },
        },
      },
    },
    orderBy: {
      type: "array",
      items: { type: "object", additionalProperties: false, ...ORDER_BY_ENTRY_SHAPE },
    },
    // Chat's grains (`SERVED_GRAINS.chat`): day to year.
    by: { type: "string", enum: CHAT_GRAINS },
    timeKey: {
      type: "string",
      description: "Group `by` another time field the dataset lists, e.g. a ship date.",
    },
    fill: {
      type: "boolean",
      description: "With `by` and a bounded time range, also return empty periods.",
    },
    timezone: {
      type: "string",
      description: "An IANA timezone for period buckets and time-filter bounds; omit for UTC.",
    },
    limit: { type: "integer", minimum: 1, maximum: 1000 },
    calculations: {
      type: "array",
      maxItems: 20,
      items: { type: "object" },
      description:
        'Exact, over all matching rows. Each is {"name":<column>, <kind>:{…}}: filter {measure,where:[comparisons]}; shift {measure,amount,unit}; window {measure, trailing:{amount,unit} | toDate:"month" | cumulative:true}; formula {op,args} (add, subtract, multiply, divide, percentChange; args: measures, earlier names, numbers); compare {to:"previousPeriod"|"previousYear",measures} adds <m>_previous, <m>_change, <m>_change_pct; rank {measure,within?,direction?}; share {measure,of?}; total {measure,of?} (the measure at the coarser grain of, on every row; no of: the grand total); nested {measure,grain:[dimensions],then:"sum"|"avg"|"min"|"max"} (measure per the selected dimensions plus grain, then aggregated: average revenue per customer). shift, window, compare need `by`. MoM %: "by":"month","calculations":[{"name":"mom","compare":{"to":"previousPeriod","measures":["revenue"]}}]',
    },
    limitBy: {
      type: "object",
      additionalProperties: false,
      required: ["n", "by"],
      properties: {
        n: { type: "integer", minimum: 1 },
        by: { type: "array", items: { type: "string" } },
      },
      description:
        'Top N per group: the first n rows of each group, in orderBy order. Top 5 products per region: "orderBy":[{"field":"region","direction":"asc"},{"field":"revenue","direction":"desc"}],"limitBy":{"n":5,"by":["region"]}',
    },
    other: {
      type: "object",
      additionalProperties: false,
      required: ["dimension", "n", "measure"],
      properties: {
        dimension: { type: "string" },
        n: { type: "integer", minimum: 1, maximum: 1000 },
        measure: { type: "string" },
        label: { type: "string" },
      },
      description:
        'The top n values of a dimension by a measure, the rest as one "Other" row: {"dimension":"country","n":5,"measure":"revenue"}',
    },
    transforms: {
      type: "array",
      maxItems: 8,
      description:
        "Only on a release without calculations: row-by-row arithmetic between two result columns. Otherwise use a formula calculation.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["op", "name", "operator", "left", "right"],
        properties: {
          op: { const: "derive" },
          name: { type: "string" },
          operator: { type: "string", enum: ["add", "subtract", "multiply", "divide"] },
          left: { type: "string" },
          right: { type: "string" },
        },
      },
    },
  },
} as const;

/**
 * The chart the model may shape, for answer cards and tiles alike (AN-V1):
 * the saved chart's options, hand-written for the model. Tiles share it.
 */
export const CHART_INPUT_SHAPE = {
  type: "object",
  additionalProperties: false,
  description:
    "Optional; kept where it fits the result. x and series name dimensions (or `period` with `by`): x is the axis, series splits it.",
  properties: {
    type: {
      type: "string",
      enum: [...CHART_TYPES],
      description: "Lines are for time; across categories use bar (a share or % on rightAxis).",
    },
    x: { type: "string" },
    series: { type: "string" },
    y: {
      type: "array",
      items: { type: "string" },
      description: "Value columns to draw: measures or calculation columns (revenue_change_pct).",
    },
    layout: {
      type: "string",
      enum: ["overlay", "small-multiples"],
      description:
        "overlay: one chart, a second axis when units differ; small-multiples: one each.",
    },
    compare: {
      type: "string",
      enum: ["previous-period", "previous-year"],
      description:
        "Each measure beside its earlier value, dashed; needs the query's compare or shift calculation.",
    },
    stack: { type: "string", enum: ["none", "stacked", "percent"] },
    orientation: { type: "string", enum: ["vertical", "horizontal"] },
    lines: {
      type: "array",
      items: { type: "string" },
      description: "Combo charts: values drawn as lines; the rest are bars.",
    },
    rightAxis: {
      type: "array",
      items: { type: "string" },
      description: "Values read against a second axis on the right.",
    },
    labels: {
      type: "object",
      additionalProperties: { type: "string" },
      description: "Names to show for fields, by field name.",
    },
    formats: {
      type: "object",
      additionalProperties: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["number", "currency", "percent"] },
          currency: { type: "string" },
          decimals: { type: "integer", minimum: 0, maximum: 6 },
          compact: { type: "boolean" },
        },
        required: ["kind"],
      },
      description:
        "How a value column's numbers read, by column, where the user wants other than the data model's: compact is 1.2M, currency a code (USD).",
    },
    referenceLines: {
      type: "array",
      items: { type: "object" },
      description:
        '{"value":1000,"label":"Target"} or {"field":"revenue","aggregate":"avg"} (min, max, median).',
    },
    display: {
      type: "object",
      description:
        "Look: legend (auto, top, bottom, right, none), xAxis/yAxis/y2Axis {show, title, min, max, scale (linear, log)}, grid (horizontal, vertical, both, none), " +
        "gridStyle, curve (smooth, straight, step), lineWidth 1-4, lineStyle, markers (auto, on, off), dataLabels, " +
        "colors {series name: #rrggbb}, topN (categories drawn before the rest are Other), order (value-desc, value-asc, label).",
    },
    table: {
      type: "object",
      description:
        "Tables: totals (none, top, bottom), frozen 0-3, border (rows, grid, none), pageSize 10/25/50/100, sort {field, direction}, " +
        'conditional {column: {"kind":"delta"} (green up, red down; invert) | {"kind":"scale"} | {"kind":"threshold","rules":[{"operator":"gte","value":100,"tone":"positive"}]}}.',
    },
  },
} as const;

export const RUN_QUERY_TOOL: BetaTool = {
  name: "run_query",
  description:
    "Run one query against a dataset from the catalog and show the result to the user as a chart or table. " +
    "Use only dataset, dimension, measure and filter names from the catalog. Filters are comparison expressions: " +
    `${FILTER_SHAPE_TEXT.comparison}. ` +
    "Where a filter's operators list isNull or isNotNull, test for no value or any value with " +
    `${FILTER_SHAPE_TEXT.nullCheck} (no right). ` +
    "Use `by` (day, week, month, quarter, year) for trends over time; and/or/not groups and relative dates go in filters. Optionally shape the chart; " +
    "the app keeps what fits the result. Returns the rows so you can describe them. " +
    "If a query fails with category budget-exceeded, its error says which limit; narrow it (shorter date range, coarser grain, fewer dimensions, or a lower limit) and run it once more before telling the user.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["dataset", "title", "query"],
    properties: {
      dataset: { type: "string", description: "A dataset name from the catalog." },
      title: {
        type: "string",
        description: "A short title for the answer card, in the user's terms.",
      },
      display: {
        type: "string",
        enum: ["answer", "inspect"],
        description:
          "Use inspect only for an intermediate query that helps choose the final query; it returns rows to you without showing a card. Always finish with an answer query. Defaults to answer.",
      },
      query: QUERY_INPUT_SHAPE,
      chart: CHART_INPUT_SHAPE,
    },
  },
};

/**
 * Production's run_query: the same tool, with `interpretation`, which
 * cites resolve_question's candidates. The embedded chat and drafts keep the
 * plain tool; the schema accepts the field from any of them.
 */
export const PUBLISHED_RUN_QUERY_TOOL: BetaTool = {
  ...RUN_QUERY_TOOL,
  input_schema: {
    ...RUN_QUERY_TOOL.input_schema,
    properties: {
      ...(RUN_QUERY_TOOL.input_schema.properties as Record<string, unknown>),
      interpretation: {
        type: "object",
        additionalProperties: false,
        description:
          "How you read the question, from resolve_question: the candidate id you took for each phrase (null if none fit), a one-sentence reason when it isn't the top candidate, what you assumed that the question didn't say and where from, and parts an earlier message supplied.",
        properties: {
          phrases: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["phrase", "candidate"],
              properties: {
                phrase: { type: "string" },
                candidate: { anyOf: [{ type: "string" }, { type: "null" }] },
                reason: { type: "string" },
              },
            },
          },
          assumptions: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["part", "value", "source"],
              properties: {
                part: {
                  type: "string",
                  enum: ["timeRange", "grain", "filter", "sort", "limit", "dataset", "measure"],
                },
                value: { type: "string" },
                source: {
                  type: "string",
                  enum: ["datasetDefault", "conventions", "model", "earlierTurn"],
                },
                turn: {
                  type: "integer",
                  description: "With earlierTurn: which of the user's messages, counting from 1.",
                },
              },
            },
          },
          carriedFrom: {
            type: "array",
            description:
              "Query parts (a filter, dimension or time range) the user set in an earlier message, not this one.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["part", "turn"],
              properties: {
                part: { type: "string" },
                turn: { type: "integer", description: "The user's message, counting from 1." },
              },
            },
          },
        },
      },
    },
  },
};

// Keyed by the protocol's category type, so a category Core adds fails the
// build here instead of being dropped as unknown.
const SEMANTIC_FAILURE_CATEGORIES: Readonly<
  Record<ProtocolSemanticInvocationFailureCategory, true>
> = {
  "configuration-invalid": true,
  "not-found": true,
  unauthenticated: true,
  forbidden: true,
  "tenant-required": true,
  "input-invalid": true,
  "budget-exceeded": true,
  cancelled: true,
  "stale-activation": true,
  "unsupported-capability": true,
  "executor-unavailable": true,
  "executor-failed": true,
  "output-invalid": true,
};

function semanticFailureCategory(
  value: unknown,
): ProtocolSemanticInvocationFailureCategory | undefined {
  return typeof value === "string" && Object.hasOwn(SEMANTIC_FAILURE_CATEGORIES, value)
    ? (value as ProtocolSemanticInvocationFailureCategory)
    : undefined;
}

/** A gateway execute response as a query outcome. */
export async function queryOutcome(response: Response): Promise<QueryOutcome> {
  const body = (await response.json().catch(() => null)) as {
    data?: Record<string, unknown>[];
    meta?: { pagination?: { limit?: unknown; offset?: unknown; hasMore?: unknown } };
    error?: {
      message?: string;
      /** The gateway's own refusals (`gatewayError`) carry their code here, with no details. */
      code?: unknown;
      /** Set on a 429 when no concurrency slot was free, rather than a rate or quota. */
      busy?: unknown;
      details?: {
        category?: unknown;
        code?: unknown;
        path?: unknown;
        retryable?: unknown;
        relist?: unknown;
      };
    };
  } | null;
  const requestId = parseRequestId(response.headers.get("x-hypequery-request-id"));
  const id = requestId ? { requestId } : {};
  if (response.ok && Array.isArray(body?.data)) {
    // Kept, so a caller knows when the rows are only the first page.
    const pagination = body.meta?.pagination;
    const page =
      pagination &&
      typeof pagination.limit === "number" &&
      typeof pagination.offset === "number" &&
      typeof pagination.hasMore === "boolean"
        ? { limit: pagination.limit, offset: pagination.offset, hasMore: pagination.hasMore }
        : undefined;
    return { ok: true, rows: body.data, ...(page ? { page } : {}), ...id };
  }
  const details = body?.error?.details;
  const category = semanticFailureCategory(details?.category);
  const code =
    typeof details?.code === "string"
      ? details.code
      : typeof body?.error?.code === "string"
        ? body.error.code
        : undefined;
  // Core says only "The invocation budget was exceeded."; the code says which limit.
  const limit = category === "budget-exceeded" ? queryLimitFailure(code) : undefined;
  const retryable = limit?.retryable ?? details?.retryable;
  return {
    ok: false,
    status: response.status,
    message: limit?.message ?? body?.error?.message ?? "The query could not run.",
    ...(category ? { category } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(typeof details?.path === "string" ? { path: details.path } : {}),
    ...(typeof retryable === "boolean" ? { retryable } : {}),
    ...(typeof details?.relist === "boolean" ? { relist: details.relist } : {}),
    ...(response.status === 429 && body?.error?.busy === true ? { busy: true as const } : {}),
    ...id,
  };
}

/**
 * What the member sees of a failed query on its step: the gateway's
 * category, code and request ID, the same ones the model and request logs
 * have. Undefined when the gateway said none of them.
 */
function failureOf(outcome: Extract<QueryOutcome, { ok: false }>): QueryFailure | undefined {
  const failure: QueryFailure = {
    ...(outcome.category ? { category: outcome.category } : {}),
    ...(outcome.code ? { code: outcome.code } : {}),
    ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
  };
  return Object.keys(failure).length ? failure : undefined;
}

/** Whether a failure means the query service is down rather than the query being wrong. */
function serviceUnavailable(outcome: Extract<QueryOutcome, { ok: false }>) {
  if (outcome.category) return outcome.category === "executor-unavailable";
  return outcome.status >= 502 && outcome.status <= 504;
}

/**
 * What the model reads back from a query: as many leading rows as fit the
 * byte budget (at most fifty), markup escaped and NUL removed, since result
 * values are untrusted and the turn is stored in Postgres.
 */
/**
 * What a per-query limit means, for the model: `budget-exceeded` read as
 * "this session's budget is used up, retrying won't help" when one query ran
 * past its time limit on a database that was slow to wake (the same query then
 * took 285 ms).
 */
const LIMIT_MEANING =
  "This one query hit a per-query limit (its time limit, 30 seconds by default, or the rows or result size it may read). It isn't a limit on this chat or session. Running it again may work if the database was slow to respond; if it is a heavy query, narrow the period, the filters or the number of groups.";

/** The latest value of the queried time field, and what it means for the period asked about. */
export type DataThrough = {
  readonly field: string;
  readonly latest: string;
  /** Said for the model, so it doesn't reason about dates: "last month" with data to 1 Oct. */
  readonly coverage?: string;
};

const DAY = 86_400_000;
const startOf = (unit: string, at: Date) => {
  const y = at.getUTCFullYear(),
    m = at.getUTCMonth(),
    d = at.getUTCDate();
  if (unit === "day") return Date.UTC(y, m, d);
  if (unit === "week") return Date.UTC(y, m, d) - ((at.getUTCDay() + 6) % 7) * DAY;
  if (unit === "month") return Date.UTC(y, m, 1);
  if (unit === "quarter") return Date.UTC(y, m - (m % 3), 1);
  return Date.UTC(y, 0, 1);
};
const shifted = (unit: string, at: number, by: number) => {
  const date = new Date(at);
  if (unit === "day") return at + by * DAY;
  if (unit === "week") return at + by * 7 * DAY;
  const months = unit === "month" ? by : unit === "quarter" ? by * 3 : by * 12;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate());
};

/**
 * The span a date-range literal covers, in UTC, up to now: "last month" is the
 * previous calendar month; "this month" and "last 30 days" run to now. Unknown
 * phrases give undefined, and no coverage is said.
 */
export function periodOf(
  value: unknown,
  now = new Date(),
): { from: number; to: number } | undefined {
  if (Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "string")) {
    const [from, to] = value.map((v) => Date.parse(v as string));
    if (Number.isNaN(from) || Number.isNaN(to)) return undefined;
    // A date-only end counts its whole day.
    const end = /^\d{4}-\d{2}-\d{2}$/.test(value[1] as string) ? to! + DAY : to!;
    return { from: from!, to: Math.min(end, now.getTime()) };
  }
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  const today = startOf("day", now);
  if (text === "today") return { from: today, to: now.getTime() };
  if (text === "yesterday") return { from: today - DAY, to: today };
  const unit = /^(this|current|last|previous) (day|week|month|quarter|year)$/.exec(text);
  if (unit) {
    const start = startOf(unit[2]!, now);
    return unit[1] === "this" || unit[1] === "current"
      ? { from: start, to: now.getTime() }
      : { from: shifted(unit[2]!, start, -1), to: start };
  }
  const span = /^(?:last|past|previous) (\d+) (day|week|month|quarter|year)s?$/.exec(text);
  if (span) return { from: shifted(span[2]!, now.getTime(), -Number(span[1])), to: now.getTime() };
  return undefined;
}

const instant = (at: number) =>
  new Date(at)
    .toISOString()
    .replace(/:\d{2}\.\d{3}Z$/, " UTC")
    .replace("T", " ");

/** What the data's end means for the period, or undefined when the period is covered. */
export function coverageOf(latest: string, period: { from: number; to: number } | undefined) {
  const end = Date.parse(
    /[zZ]|[+-]\d{2}:?\d{2}$/.test(latest) ? latest : `${latest.replace(" ", "T")}Z`,
  );
  if (!period || Number.isNaN(end)) return undefined;
  if (end < period.from)
    return `The data ends at ${instant(end)}, before this period starts (${instant(period.from)}): it holds no rows for this period. Say so; don't present the result as the period's number.`;
  // A day's slack: data loaded daily is current.
  if (end < period.to - DAY)
    return `The data ends at ${instant(end)}, but this period runs to ${instant(period.to)}: it covers only part of the period. Say so, and don't compare it with complete periods.`;
  return undefined;
}

function toolResultContent(outcome: QueryOutcome, warning?: string, dataThrough?: DataThrough) {
  if (!outcome.ok)
    return forModel(
      JSON.stringify({
        error: outcome.message,
        ...(outcome.category === "budget-exceeded" ? { meaning: LIMIT_MEANING } : {}),
        ...(outcome.category ? { category: outcome.category } : {}),
        ...(outcome.code ? { code: outcome.code } : {}),
        ...(outcome.path ? { path: outcome.path } : {}),
        ...(outcome.retryable === undefined ? {} : { retryable: outcome.retryable }),
        ...(outcome.relist === undefined ? {} : { relist: outcome.relist }),
        ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
      }),
    );
  let shown = Math.min(outcome.rows.length, MAX_ROWS_TO_MODEL);
  for (;;) {
    const text = forModel(
      JSON.stringify({
        rowCount: outcome.rows.length,
        ...(warning ? { warning } : {}),
        ...(dataThrough ? { dataThrough } : {}),
        ...(outcome.rows.length > shown ? { showingFirst: shown } : {}),
        rows: outcome.rows.slice(0, shown),
      }),
    );
    if (text.length <= MAX_TOOL_RESULT_BYTES || shown === 0) return text;
    shown = Math.floor(shown / 2);
  }
}

/** What a deployment's dataset says about its fields, for charts and query checks. */
export function datasetShape(
  deployment: ProtocolDeploymentContractAnyVersion,
  dataset: string,
): DatasetShape | undefined {
  const found = deployment.datasets.find((candidate) => String(candidate.name) === dataset);
  if (!found) return undefined;
  const timeDimensions = new Set(
    found.dimensions
      .filter((dimension) => dimension.type === "timestamp")
      .map((dimension) => String(dimension.name)),
  );
  const formats: Record<string, NonNullable<ChartSpec["format"]>> = {};
  for (const measure of found.measures) {
    const named = measure as { format?: string; currency?: string };
    // A measure's recorded currency reads as money ("€12,044"), whatever its format says.
    if (named.format === "percent") formats[String(measure.name)] = { kind: "percent" };
    else if (named.currency && /^[A-Z]{3}$/.test(named.currency))
      formats[String(measure.name)] = { kind: "currency", currency: named.currency };
    else if (named.format === "integer")
      formats[String(measure.name)] = { kind: "number", decimals: 0 };
  }
  const labels: Record<string, string> = {};
  for (const field of [...found.dimensions, ...found.measures]) {
    const label = (field as { label?: string }).label;
    if (label) labels[String(field.name)] = label;
  }
  const additive = new Set(
    found.measures
      .filter((measure) => {
        const aggregation = (measure as { aggregation?: string }).aggregation;
        return aggregation === "sum" || aggregation === "count";
      })
      .map((measure) => String(measure.name)),
  );
  return { timeDimensions, formats, labels, additive };
}

/**
 * Runs one `run_query` call: validates the model's input, runs it, and
 * returns the tool result for the model and, when it ran, the answer card.
 * With the dataset's shape, a query grouped by a time grain drops dates and
 * timestamps from its dimensions first (the grain already groups by time; a
 * timestamp would return a row per event), and the chart takes the measure's
 * format.
 */
export async function runQueryTool(
  toolUseId: string,
  input: unknown,
  runQuery: RunQuery,
  shapeOf?: (dataset: string) => DatasetShape | undefined,
  /** What the queried release runs (`queryFeaturesFor`); the widest grammar when unknown. */
  features: QueryFeatures = DEFAULT_QUERY_FEATURES,
  /** The turn record's observer; it must not throw. */
  observe?: QueryObserver,
  /**
   * The latest value of a time field in a dataset, as the member may read it.
   * Read when the query filters on a date range, so the reply can say where the
   * data ends: "last month" with data through 1 October holds 8 hours.
   */
  latestOf?: (dataset: string, field: string) => Promise<string | undefined>,
): Promise<{
  readonly answer: (Answer & { readonly rowCount: number }) | null;
  readonly content: string;
  readonly isError: boolean;
  /**
   * The query service didn't answer: the executor reported `executor-unavailable`,
   * or an uncategorized 502–504 (the gateway's own outages, such as no active
   * release or metering being down, carry no semantic category). Never a
   * categorized failure of the query itself.
   */
  readonly unavailable?: boolean;
  /** Why the query failed, as the gateway said: for the chat's step. */
  readonly failure?: QueryFailure;
}> {
  const started = Date.now();
  const parsed = runQueryInputSchema.safeParse(input);
  if (!parsed.success) {
    // The chart.compare refusal is written for the model and says what to do instead.
    const explained = parsed.error.issues.find(
      (issue) => issue.path[0] === "chart" && issue.path.at(-1) === "compare",
    )?.message;
    const issues = issuesForModel(parsed.error);
    const raw = (input ?? {}) as { dataset?: unknown; title?: unknown; display?: unknown };
    observe?.({
      toolUseId,
      display: raw.display === "inspect" ? "inspect" : "answer",
      ...(typeof raw.dataset === "string" ? { dataset: raw.dataset } : {}),
      ...(typeof raw.title === "string" ? { title: raw.title } : {}),
      invalid: issues,
      durationMs: Date.now() - started,
    });
    return {
      answer: null,
      content:
        `The tool input was invalid (${issues}). Use run_query with a catalog dataset, a title and a query.` +
        (explained && !issues.includes(explained) ? ` ${explained}` : ""),
      isError: true,
    };
  }
  // Where the release runs calculations, arithmetic is a formula, which can be saved as a measure
  // (decision 0032 §5); `derive` is for contract 2 releases, which have none.
  if (features.calculations) {
    const derived = (parsed.data.query.transforms ?? []).filter(
      (transform) => transform.op === "derive",
    );
    if (derived.length)
      return {
        answer: null,
        content: `This release runs calculations: write ${derived
          .map(
            (transform) =>
              `${transform.name} as {"name":"${transform.name}","formula":{"op":"${transform.operator}","args":["${transform.left}","${transform.right}"]}} in query.calculations`,
          )
          .join(", and ")}, not as a derive transform.`,
        isError: true,
      };
  }
  // The schema checked Core's grammar at its widest; this release may run less.
  if (
    features.extension !== DEFAULT_QUERY_FEATURES.extension ||
    features.calculations !== DEFAULT_QUERY_FEATURES.calculations
  ) {
    const issues = queryProtocolIssues(parsed.data.query, features);
    if (issues.length)
      return {
        answer: null,
        content: `The query can't run on this release (${issues
          .map((issue) => `query.${issue.path.join(".")}: ${issue.message}`)
          .join("; ")}).`,
        isError: true,
      };
  }
  const shape = shapeOf?.(parsed.data.dataset);
  const asked = parsed.data.query;
  const dropped =
    shape && asked.by
      ? (asked.dimensions ?? []).filter((name) => shape.timeDimensions.has(name))
      : [];
  const query = dropped.length
    ? {
        ...asked,
        dimensions: (asked.dimensions ?? []).filter((name) => !dropped.includes(name)),
        orderBy: asked.orderBy?.filter((order) => !dropped.includes(order.field)),
      }
    : asked;
  // A chart must draw what it claims (AN-V1): a comparison needs its calculation.
  const chartProblems = chartHintProblems(query, parsed.data.chart);
  if (chartProblems.length)
    return {
      answer: null,
      content: forModel(`The chart doesn't fit the query: ${chartProblems.join(" ")}`),
      isError: true,
    };
  const rawOutcome = await runQuery(parsed.data.dataset, transformExecutionQuery(query));
  const outcome: QueryOutcome = rawOutcome.ok
    ? { ...rawOutcome, rows: applyQueryTransforms(rawOutcome.rows, query.transforms) }
    : rawOutcome;
  // A compare or topN over a capped result covers only its first rows: say so, as the card does.
  const firstRows = rawOutcome.ok
    ? transformedFromFirstRows(query, rawOutcome.rows.length, rawOutcome.page)
    : null;
  const deprecated = (query.transforms ?? []).some((transform) =>
    DEPRECATED_TRANSFORMS.has(transform.op),
  );
  const note =
    (dropped.length
      ? `Note: ${dropped.join(", ")} was left out of the dimensions; "by": "${asked.by}" already groups by time (rows come back per period).\n`
      : "") +
    (deprecated
      ? "Note: the compare and topN transforms are deprecated and work only on the first rows of a result; use a compare or rank calculation, or limitBy, which are exact.\n"
      : "");
  const failure = outcome.ok ? undefined : failureOf(outcome);
  // The time field a date range filters on, when the query has one at the top level.
  const dateFilter = (query.filters ?? []).find(
    (filter) =>
      filter.kind === "comparison" &&
      filter.operator === "inDateRange" &&
      filter.left.kind === "reference" &&
      Boolean(shape?.timeDimensions.has(filter.left.name)),
  );
  const dateField =
    dateFilter?.kind === "comparison" && dateFilter.left.kind === "reference"
      ? dateFilter.left.name
      : undefined;
  const latest =
    outcome.ok && dateField && latestOf
      ? await latestOf(parsed.data.dataset, dateField).catch(() => undefined)
      : undefined;
  const coverage =
    latest && dateFilter && "right" in dateFilter && dateFilter.right.kind === "literal"
      ? coverageOf(latest, periodOf(dateFilter.right.value))
      : undefined;
  const dataThrough =
    dateField && latest
      ? { field: dateField, latest, ...(coverage ? { coverage } : {}) }
      : undefined;
  const answer =
    outcome.ok && parsed.data.display === "answer"
      ? {
          answerId: toolUseId,
          title: parsed.data.title,
          dataset: parsed.data.dataset,
          query,
          chart: chooseChart(query, parsed.data.chart, shape),
          rowCount: outcome.rows.length,
          ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
        }
      : null;
  observe?.({
    toolUseId,
    display: parsed.data.display,
    dataset: parsed.data.dataset,
    title: parsed.data.title,
    query,
    outcome,
    ...(dropped.length ? { droppedDimensions: dropped } : {}),
    ...(answer ? { answer } : {}),
    ...(parsed.data.interpretation ? { interpretation: parsed.data.interpretation } : {}),
    durationMs: Date.now() - started,
  });
  return {
    answer,
    content:
      note +
      toolResultContent(
        outcome,
        firstRows !== null ? firstRowsNote(firstRows) : undefined,
        dataThrough,
      ),
    isError: !outcome.ok,
    ...(!outcome.ok && serviceUnavailable(outcome) ? { unavailable: true } : {}),
    ...(failure ? { failure } : {}),
  };
}
