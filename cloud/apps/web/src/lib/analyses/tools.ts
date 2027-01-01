import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import {
  DATE_PRESET_NAMES,
  dateRangeSchema,
  MAX_GROUP_CONDITIONS,
  MAX_PINNED_FILTERS,
  NULL_CHECK_OPERATORS,
  SHARED_FILTER_OPERATORS,
  type AnalysisDocument,
} from "./document";
import {
  analysisOperationSchema,
  newTileSchema,
  type AnalysisOperation,
  type AnalysisSetup,
  type NewTile,
} from "./operations";
import { forModel, issuesForModel, jsonForModel } from "@/lib/chat/model-text";
import { chartHintProblems } from "./chart-hint";
import {
  CHART_INPUT_SHAPE,
  FILTER_SHAPE_TEXT,
  ORDER_BY_ENTRY_SHAPE,
  QUERY_INPUT_SHAPE,
} from "./run-query";

/** A tile named in filter coverage: by id, since two tiles may share a title. */
export type AnalysisCoverageTile = { readonly id: string; readonly title: string };

export type AnalysisFilterCoverage = {
  /** A filter name, or an "any of" group's names joined by " or " ("plan or country"). */
  readonly filter: string;
  readonly appliesTo: readonly AnalysisCoverageTile[];
  readonly skipped: readonly AnalysisCoverageTile[];
  readonly ignored: readonly AnalysisCoverageTile[];
  /** Tiles whose own filters read the same field, so theirs wins (see `TileFilterPlan`). */
  readonly overridden?: readonly AnalysisCoverageTile[];
};

/**
 * Which tiles the dashboard's date range bounds. A tile whose dataset has no
 * time field (`noTimeField`: org units, topics) shows all of its rows whatever
 * the range; one set to ignore the range (`ignored`) does too. One whose own
 * filters bound the same date (`overridden`, e.g. "last 90 days") keeps them.
 */
export type AnalysisDateCoverage = {
  readonly appliesTo: readonly AnalysisCoverageTile[];
  readonly noTimeField: readonly AnalysisCoverageTile[];
  readonly ignored: readonly AnalysisCoverageTile[];
  readonly overridden?: readonly AnalysisCoverageTile[];
};

/**
 * What the assistant can do with the end user's analyses (decision 0015 §7):
 * read them, and create or edit them through structured operations.
 * Every save goes through the same owner, permission-set and revision checks
 * as the end user's own.
 */
export interface AnalysisToolCallbacks {
  list(): Promise<
    readonly { readonly id: string; readonly title: string; readonly tileCount: number }[]
  >;
  get(analysisId: string): Promise<{
    readonly id: string;
    readonly revision: number;
    readonly document: AnalysisDocument;
  } | null>;
  create(
    title: string,
    tiles: readonly NewTile[],
    setup?: AnalysisSetup,
  ): Promise<AnalysisToolOutcome>;
  /** Applies the operations only if the analysis is still at `revision`, as the model read it. */
  update(
    analysisId: string,
    revision: number,
    operations: readonly AnalysisOperation[],
  ): Promise<AnalysisToolOutcome>;
}

export type AnalysisToolOutcome =
  | {
      readonly ok: true;
      readonly analysisId: string;
      readonly title: string;
      readonly revision: number;
      readonly document?: AnalysisDocument;
      readonly filterCoverage?: readonly AnalysisFilterCoverage[];
      readonly dateCoverage?: AnalysisDateCoverage;
      readonly warnings?: readonly string[];
    }
  | { readonly ok: false; readonly message: string };

/** What the end user's view should do after the assistant changed an analysis. */
export type AnalysisEvent = {
  readonly type: "analysis";
  readonly action: "created" | "updated";
  readonly analysisId: string;
  readonly title: string;
  readonly revision: number;
};

const FILTER_SHAPE =
  FILTER_SHAPE_TEXT.comparison +
  `, or, only where the filter lists the operator, ${FILTER_SHAPE_TEXT.nullCheck} (isNull for "is not set"), with no right`;

/**
 * run_query's fields whose descriptions carry its worked examples: the model
 * reads them there once, so tiles point to them rather than repeating them.
 */
const DESCRIBED_IN_RUN_QUERY = ["filters", "calculations", "limitBy", "other"] as const;
const AS_IN_RUN_QUERY = "As in run_query.";

const queryShape = {
  type: "object",
  description: `The same query shape run_query takes. Filters are comparison expressions: ${FILTER_SHAPE}.`,
  // run_query's fields; these objects were never closed to extra keys, so they stay open.
  properties: {
    ...QUERY_INPUT_SHAPE.properties,
    ...Object.fromEntries(
      DESCRIBED_IN_RUN_QUERY.map((field) => [
        field,
        { ...QUERY_INPUT_SHAPE.properties[field], description: AS_IN_RUN_QUERY },
      ]),
    ),
    orderBy: { type: "array", items: { type: "object", ...ORDER_BY_ENTRY_SHAPE } },
  },
} as const;

/** The chart answer cards take (`run_query`): one shape for chat and tiles (AN-V1). */
const chartShape = CHART_INPUT_SHAPE;

/** The chart an edit changes: every option may also be null, back to its default. */
const chartPatchShape = {
  ...CHART_INPUT_SHAPE,
  description:
    "Merged over the tile's chart, option by option, so send only what changes. null puts an option back to its default: " +
    '{"display":{"yAxis":{"max":null},"topN":null,"colors":{"Revenue":null}},"referenceLines":null}.',
  properties: Object.fromEntries(
    Object.entries(CHART_INPUT_SHAPE.properties).map(([name, shape]) => [
      name,
      {
        ...shape,
        type: [shape.type, "null"],
        ...("enum" in shape ? { enum: [...shape.enum, null] } : {}),
      },
    ]),
  ),
};

/** How a tile sits on the dashboard, besides what it shows: on a new tile and an edit alike. */
const tileSettingsShape = {
  hideTitle: {
    type: "boolean",
    description: "Whether the tile shows without its title; false shows it again.",
  },
  compare: {
    type: ["string", "null"],
    enum: ["previous-period", "previous-year", null],
    description:
      "Sets the whole tile beside its earlier period, whatever date range the dashboard shows: a chart along time draws it dashed, a number shows its change. " +
      "Needs no calculation, so prefer it to chart.compare. null stops comparing.",
  },
  ignoreFilters: {
    type: "array",
    items: { type: "string" },
    description:
      "Dashboard filter names this tile ignores, e.g. for an all-regions total; [] takes them all.",
  },
  ignoreDateRange: {
    type: "boolean",
    description: "Whether the dashboard's date range skips this tile.",
  },
  ignoreDashboardFilters: {
    type: "boolean",
    description:
      "Whether every dashboard filter, the date range included, skips this tile, now and as filters are added; false takes them again. Prefer it to listing each filter in ignoreFilters.",
  },
  layout: {
    type: "object",
    description:
      "The tile's size, merged over its current one: w columns of a 4-column grid (1 quarter to 4 full width), h 1 normal or 2 tall, or height its chart's height in pixels (80-900). Left out, a new tile sizes by its chart type.",
    properties: {
      w: { type: "integer", enum: [1, 2, 3, 4] },
      h: { type: "integer", enum: [1, 2] },
      height: { type: "integer", minimum: 80, maximum: 900 },
    },
  },
} as const;

const tileShape = {
  type: "object",
  required: ["title", "dataset", "query"],
  properties: {
    title: { type: "string" },
    dataset: { type: "string", description: "A dataset name from the catalog." },
    query: queryShape,
    chart: chartShape,
    ...tileSettingsShape,
  },
} as const;

const scalarShape = { type: ["string", "number", "boolean", "null"] } as const;
/** One dashboard filter condition, as `set_filters` takes it alone or in a group. */
const sharedConditionShape = {
  type: "object",
  required: ["filter", "operator"],
  properties: {
    filter: { type: "string", description: "A filter name from the catalog." },
    operator: {
      type: "string",
      enum: [...SHARED_FILTER_OPERATORS, ...NULL_CHECK_OPERATORS],
      description:
        "isNull (is not set) and isNotNull (is set) take no value and work only on filters whose operators list them.",
    },
    value: {
      anyOf: [scalarShape, { type: "array", items: scalarShape }],
      description: "Required for every operator except isNull and isNotNull.",
    },
  },
} as const;

const tileIdShape = { type: "string", description: "A tile id from get_analysis." } as const;

/** One schema per operation, so the model sees each shape it can send. */
const DATE_RANGE_SHAPES = [
  {
    type: "object",
    required: ["preset"],
    properties: {
      preset: { type: "string", enum: [...DATE_PRESET_NAMES] },
    },
  },
  {
    type: "object",
    required: ["from", "to"],
    properties: { from: { type: "string" }, to: { type: "string" } },
  },
] as const;

const operationShapes = [
  {
    type: "object",
    required: ["op", "tile"],
    properties: {
      op: { const: "add_tile" },
      tile: tileShape,
      position: { type: "integer", minimum: 0, description: "Defaults to the end." },
    },
  },
  {
    type: "object",
    required: ["op", "tileId"],
    properties: {
      op: { const: "update_tile" },
      tileId: tileIdShape,
      title: { type: "string" },
      dataset: {
        type: "string",
        description: "To move the tile to another dataset; send the query for it too.",
      },
      query: {
        ...queryShape,
        description:
          "Replaces the whole query, so send all of it, what stays the same included. Its filters are this tile's own, and hold together with the dashboard's.",
      },
      chart: chartPatchShape,
      ...tileSettingsShape,
    },
  },
  {
    type: "object",
    required: ["op", "tileId"],
    properties: { op: { const: "remove_tile" }, tileId: tileIdShape },
  },
  {
    type: "object",
    required: ["op", "tileId", "position"],
    properties: {
      op: { const: "move_tile" },
      tileId: tileIdShape,
      position: { type: "integer", minimum: 0 },
    },
  },
  {
    type: "object",
    required: ["op", "title"],
    properties: { op: { const: "rename" }, title: { type: "string" } },
  },
  {
    type: "object",
    required: ["op", "tileId", "filters"],
    description:
      "Replaces one chart's own filters, keeping the rest of its query. Use for a filter that is part of what that chart means " +
      '("Enterprise revenue", "EMEA signups": it belongs in the chart\'s title). They are saved on the chart, shown on it and hold together ' +
      "with the dashboard's filters; a dashboard filter on the same field is left out for that chart. [] removes them.",
    properties: {
      op: { const: "set_tile_filters" },
      tileId: tileIdShape,
      filters: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          description: `A comparison: ${FILTER_SHAPE}; or an and/or/not group, as in run_query.`,
        },
      },
    },
  },
  {
    type: "object",
    required: ["op", "filters"],
    description:
      "Replaces the dashboard's filters: what viewers slice every chart by. Each applies to every tile whose dataset can take it " +
      '(unless the tile ignores it). Use when the user narrows what they look at across the dashboard ("show me EMEA", "only Pro plans"). ' +
      'The entries all hold together; for "this or that" across different filters ("plan is Pro or country is US"), send one entry ' +
      '{"any":[…conditions]}. A group reaches a tile only if its dataset takes every condition in it; other tiles skip it whole. ' +
      'For several values of one filter, use "in" instead of a group.',
    properties: {
      op: { const: "set_filters" },
      filters: {
        type: "array",
        maxItems: 10,
        items: {
          anyOf: [
            sharedConditionShape,
            {
              type: "object",
              required: ["any"],
              description: "An any-of group: holds when any of its conditions does.",
              properties: {
                any: {
                  type: "array",
                  minItems: 2,
                  maxItems: MAX_GROUP_CONDITIONS,
                  items: sharedConditionShape,
                },
              },
            },
          ],
        },
      },
    },
  },
  {
    type: "object",
    required: ["op", "dateRange"],
    properties: {
      op: { const: "set_date_range" },
      dateRange: {
        description: "A preset, a from/to pair of YYYY-MM-DD dates, or null to clear it.",
        anyOf: [...DATE_RANGE_SHAPES, { type: "null" }],
      },
    },
  },
  {
    type: "object",
    required: ["op", "display"],
    description:
      "Changes the display defaults every chart on the dashboard takes unless a tile sets its own (same fields as a chart's display). " +
      "Merged option by option like a tile's chart: an option set to null goes back to its default, and display null clears them all.",
    properties: {
      op: { const: "set_display" },
      display: { type: ["object", "null"] },
    },
  },
  {
    type: "object",
    required: ["op", "filters"],
    description:
      "Sets the filters shown on the filter bar ready to pick, with no value yet: the ones people slice this by. Any field a tile's dataset can filter by, a related dataset's too (project.name); prefer a name to an id. An empty list removes them.",
    properties: {
      op: { const: "pin_filters" },
      filters: { type: "array", maxItems: 6, items: { type: "string" } },
    },
  },
] as const;

export const ANALYSIS_TOOLS: readonly BetaTool[] = [
  {
    name: "list_analyses",
    description: "List the user's saved analyses (dashboards): id, title and tile count.",
    input_schema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "get_analysis",
    description:
      "Read one analysis: its tiles (each a query and chart), shared filters and date range.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["analysisId"],
      properties: { analysisId: { type: "string" } },
    },
  },
  {
    name: "create_analysis",
    description:
      "Create a new analysis (a dashboard the user can keep, rearrange and share in their organisation) from one or more tiles. " +
      "Use when the user asks to build, save or pin something as a dashboard or overview.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["title", "tiles"],
      properties: {
        title: {
          type: "string",
          description:
            'A short name for what it shows, in the user\'s words, e.g. "MRR overview" or "Weekly revenue". Never "Untitled", "Dashboard" or "Analysis".',
        },
        tiles: { type: "array", items: tileShape, minItems: 1, maxItems: 12 },
        dateRange: {
          description:
            "The date range it opens with, e.g. last-12-months for trends. Leave it out for a point-in-time view.",
          anyOf: DATE_RANGE_SHAPES,
        },
        filters: {
          type: "array",
          maxItems: 6,
          items: { type: "string" },
          description:
            "1–3 filter names from the tiles' datasets that people would slice it by (e.g. plan, currency, project.name; a name rather than an id), shown on the filter bar ready to pick with no value. They narrow nothing until set.",
        },
      },
    },
  },
  {
    name: "update_analysis",
    description:
      "Change an existing analysis with a list of operations, applied in order. " +
      "Read it with get_analysis first and send the revision you read: if the user changed it since, " +
      "nothing is applied and you should read it again.",
    input_schema: {
      type: "object",
      additionalProperties: false,
      required: ["analysisId", "revision", "operations"],
      properties: {
        analysisId: { type: "string" },
        revision: { type: "integer", description: "The revision get_analysis returned." },
        operations: { type: "array", minItems: 1, maxItems: 20, items: { anyOf: operationShapes } },
      },
    },
  },
];

export const ANALYSIS_TOOL_NAMES = new Set(ANALYSIS_TOOLS.map((tool) => tool.name));

/**
 * Production chat only, where the chat has a dashboard pane: opens one
 * of the member's dashboards beside the chat. It changes nothing. Kept out of
 * `ANALYSIS_TOOLS`, which the embedded chat also offers and has no pane.
 */
export const OPEN_ANALYSIS_TOOL: BetaTool = {
  name: "open_analysis",
  description:
    "Open one of the user's dashboards beside the chat, when they ask to see it. Changes nothing.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["analysisId"],
    properties: {
      analysisId: { type: "string", description: "An id from list_analyses or get_analysis." },
    },
  },
};

/** open_analysis's input: the same id get_analysis takes. */
export const openAnalysisInput = z.object({ analysisId: z.string().uuid() }).strict();

const getInput = z.object({ analysisId: z.string().uuid() }).strict();
const createInput = z
  .object({
    title: z.string().trim().min(1).max(120),
    tiles: z.array(newTileSchema).min(1).max(12),
    dateRange: dateRangeSchema.optional(),
    filters: z.array(z.string()).max(MAX_PINNED_FILTERS).optional(),
  })
  .strict();
const updateInput = z
  .object({
    analysisId: z.string().uuid(),
    revision: z.number().int().min(1),
    operations: z.array(analysisOperationSchema).min(1).max(20),
  })
  .strict();

/**
 * Runs one analysis tool; returns what the model reads back, and an event for
 * the end user's view. A failure, including an unexpected one, is a tool
 * error the model can act on, never the end of the turn.
 */
export async function runAnalysisTool(
  name: string,
  input: unknown,
  callbacks: AnalysisToolCallbacks,
): Promise<{
  readonly content: string;
  readonly isError: boolean;
  readonly event?: AnalysisEvent;
}> {
  try {
    return await runAnalysisToolUnguarded(name, input, callbacks);
  } catch (error) {
    console.error("embed chat: analysis tool failed", {
      tool: name,
      error: error instanceof Error ? error.message : "unknown",
    });
    return { content: "The analysis couldn't be saved. Try again later.", isError: true };
  }
}

/**
 * A saved tile may carry a `chart.compare` its query has no calculation for,
 * from before AN-V1, which draws nothing. The model reads the
 * document without it, so it neither describes such a tile as a comparison
 * nor copies the field back into an edit it would refuse.
 */
function withoutUndrawnCompare<T extends { readonly document: AnalysisDocument }>(found: T): T {
  return {
    ...found,
    document: {
      ...found.document,
      tiles: found.document.tiles.map((tile) => {
        const { compare } = tile.chart;
        if (compare === undefined || !chartHintProblems(tile.query, { compare }).length)
          return tile;
        const chart = { ...tile.chart };
        delete chart.compare;
        return { ...tile, chart };
      }),
    },
  };
}

async function runAnalysisToolUnguarded(
  name: string,
  input: unknown,
  callbacks: AnalysisToolCallbacks,
) {
  if (name === "list_analyses")
    return { content: jsonForModel({ analyses: await callbacks.list() }), isError: false };

  if (name === "get_analysis") {
    const parsed = getInput.safeParse(input);
    const found = parsed.success ? await callbacks.get(parsed.data.analysisId) : null;
    return found
      ? { content: jsonForModel(withoutUndrawnCompare(found)), isError: false }
      : { content: "There is no analysis with that id. Use list_analyses.", isError: true };
  }

  let outcome: AnalysisToolOutcome;
  if (name === "create_analysis") {
    const parsed = createInput.safeParse(input);
    outcome = parsed.success
      ? await callbacks.create(parsed.data.title, parsed.data.tiles, {
          ...(parsed.data.dateRange ? { dateRange: parsed.data.dateRange } : {}),
          ...(parsed.data.filters ? { pinnedFilters: parsed.data.filters } : {}),
        })
      : { ok: false, message: `The input is invalid: ${issuesForModel(parsed.error)}.` };
  } else {
    const parsed = updateInput.safeParse(input);
    outcome = parsed.success
      ? await callbacks.update(parsed.data.analysisId, parsed.data.revision, parsed.data.operations)
      : { ok: false, message: `The input is invalid: ${issuesForModel(parsed.error)}.` };
  }
  if (!outcome.ok) return { content: forModel(outcome.message), isError: true };
  return {
    content: jsonForModel({
      analysisId: outcome.analysisId,
      title: outcome.title,
      revision: outcome.revision,
      ...(outcome.document ? { document: outcome.document } : {}),
      ...(outcome.filterCoverage ? { filterCoverage: outcome.filterCoverage } : {}),
      ...(outcome.dateCoverage ? { dateCoverage: outcome.dateCoverage } : {}),
      ...(outcome.warnings?.length ? { warnings: outcome.warnings } : {}),
    }),
    isError: false,
    event: {
      type: "analysis" as const,
      action: name === "create_analysis" ? ("created" as const) : ("updated" as const),
      analysisId: outcome.analysisId,
      title: outcome.title,
      revision: outcome.revision,
    },
  };
}
