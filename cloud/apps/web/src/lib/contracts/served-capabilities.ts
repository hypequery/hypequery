import type { ProtocolDatasetQuery, ProtocolQueryTimeGrain } from "@hypequery/protocol";
import { QUERY_TIME_GRAINS } from "./accessors";

/**
 * What each app surface serves of Core's dataset query: the one table the
 * REST gateway, hosted MCP, chat and dashboard tiles, the client contract and
 * the OpenAPI docs read, so they don't disagree about a field or a grain.
 *
 * A field's handling on a surface:
 * - `serve`: the surface takes it from its caller and it reaches the executor.
 * - `endpoint`: decided by the route, never by the caller (`kind`, `dataset`).
 * - `unmapped`: the surface has no slot for it. REST and MCP refuse a caller
 *   naming it by name rather than drop it, since dropping it would answer a
 *   different question; the other surfaces simply don't offer it.
 *
 * Every field is expression extension 2 at most, and the executor runs any of
 * them against either contract version (it sends each operation at the lowest
 * invocation version that carries it). Whether a release can answer one is the
 * data plane's check against the dataset: a contract 2 dataset declares no
 * segments, so naming one is refused like any unknown name.
 *
 * Keyed by `keyof ProtocolDatasetQuery`, so a field Core adds fails the
 * typecheck here until the app decides what each surface does with it. A surface
 * that starts serving a field changes its cell here, not a copy elsewhere.
 */
export const QUERY_SURFACES = ["rest", "mcp", "chat", "clientContract", "openApi"] as const;
export type QuerySurface = (typeof QUERY_SURFACES)[number];
export type QueryFieldHandling = "serve" | "endpoint" | "unmapped";

type Row = Readonly<Record<QuerySurface, QueryFieldHandling>>;

const ENDPOINT: Row = {
  rest: "endpoint",
  mcp: "endpoint",
  chat: "endpoint",
  clientContract: "endpoint",
  openApi: "endpoint",
};
const EVERYWHERE: Row = {
  rest: "serve",
  mcp: "serve",
  chat: "serve",
  clientContract: "serve",
  openApi: "serve",
};
/** REST runs it; MCP's `query_dataset`, chat and the client contract have no slot yet. */
const REST_ONLY: Row = {
  rest: "serve",
  mcp: "unmapped",
  chat: "unmapped",
  clientContract: "unmapped",
  openApi: "serve",
};

export const SERVED_QUERY_FIELDS = {
  kind: ENDPOINT,
  dataset: ENDPOINT,
  dimensions: EVERYWHERE,
  measures: EVERYWHERE,
  filters: EVERYWHERE,
  having: EVERYWHERE,
  orderBy: EVERYWHERE,
  limit: EVERYWHERE,
  offset: { ...EVERYWHERE, chat: "unmapped" },
  /** `grain` on MCP's `query_dataset`. */
  by: EVERYWHERE,
  timezone: EVERYWHERE,
  /** MCP always asks for it; chat reads the rows only. */
  includeMeta: { ...EVERYWHERE, chat: "unmapped" },
  // RFC 0029: `query_dataset` doesn't advertise them; run_query and tiles take them.
  timeKey: { ...REST_ONLY, chat: "serve" },
  fill: { ...REST_ONLY, chat: "serve" },
  // RFC 0015: `query_dataset` advertises segments for a dataset that declares them.
  segments: { ...REST_ONLY, mcp: "serve", chat: "serve" },
  // RFC 0026: run_query and tiles take calculations, limitBy and other.
  calculations: { ...REST_ONLY, chat: "serve" },
  limitBy: { ...REST_ONLY, chat: "serve" },
  other: { ...REST_ONLY, chat: "serve" },
} as const satisfies Record<keyof ProtocolDatasetQuery, Row>;

export type QueryField = keyof typeof SERVED_QUERY_FIELDS;

/** The query fields a surface handles one way, in table order. */
export function queryFieldsFor(
  surface: QuerySurface,
  handling: QueryFieldHandling,
): readonly QueryField[] {
  return Object.freeze(
    (Object.keys(SERVED_QUERY_FIELDS) as QueryField[]).filter(
      (field) => SERVED_QUERY_FIELDS[field][surface] === handling,
    ),
  );
}

const COARSE_GRAINS: readonly ProtocolQueryTimeGrain[] = Object.freeze(
  QUERY_TIME_GRAINS.filter((grain) => grain !== "minute" && grain !== "hour"),
);

/**
 * The grains each surface serves for a timed dataset. The executor runs every
 * grain on either contract version; chat offers the model day to year: tiles
 * group by day at the finest, and dashboard ranges, period spans and chart
 * axes are day-based, so minute and hour wait until they handle sub-day
 * buckets. Core's client contract describes day to year only. MCP serves
 * whatever Core's
 * `query_dataset` schema advertises, so the app refuses none of them.
 */
export const SERVED_GRAINS = {
  rest: QUERY_TIME_GRAINS,
  mcp: QUERY_TIME_GRAINS,
  chat: COARSE_GRAINS,
  // Core's client contract emits day to year (`PORTABLE_TIME_GRAINS`).
  clientContract: COARSE_GRAINS,
  openApi: QUERY_TIME_GRAINS,
} as const satisfies Record<QuerySurface, readonly ProtocolQueryTimeGrain[]>;

/** The grains a surface serves for one dataset: none without a time field. */
export function servedGrains(
  surface: QuerySurface,
  dataset: { readonly timeField?: unknown },
): readonly ProtocolQueryTimeGrain[] {
  return dataset.timeField === undefined ? [] : SERVED_GRAINS[surface];
}
