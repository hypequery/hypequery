import {
  PROTOCOL_EVENT_OPERATION_LIMITS as LIMITS,
  PROTOCOL_FUNNEL_COLUMNS,
  PROTOCOL_RETENTION_COLUMNS,
  ProtocolExpressionError,
  parseProtocolEventWindow,
  validateProtocolEventOperation,
} from "@hypequery/protocol";
import type { EventDatasetModel } from "./field-catalog";
import { comparisonFilter, type FilterScalar } from "./filters";
import { eventOperationSchema, type EventOperation, type EventTile } from "./event-tile";

/**
 * The event tile editor's draft: a funnel or retention picked from
 * what an event dataset offers, and the operation it saves. The operation is
 * the shape chat's `run_event_analysis` sends (RFC 0027): steps and the
 * retention events are `eq` (or `in`, for several values) comparisons on the
 * dataset's event field, and `filters` holds one bounded `inDateRange` on its
 * time field. Whatever a saved tile holds that the editor can't show (another
 * condition, a custom range, an entity or timezone) is kept as it is.
 */

type Expression = Record<string, unknown>;
export type EventKind = EventOperation["kind"];
export type CohortGrain = "day" | "week" | "month";
export type WindowUnit = "second" | "minute" | "hour" | "day" | "week";

/** One step, or retention's starting or returning event: values of one field, then any kept conditions. */
export type EventStepDraft = {
  /** The result's name for a funnel step, an identifier; ignored for retention. */
  readonly name: string;
  readonly field: string;
  /** One value is `eq`, several `in`; none until picked. */
  readonly values: readonly FilterScalar[];
  /** Conditions from a saved tile the editor doesn't show as values, kept as they are. */
  readonly kept: readonly Expression[];
};

export type EventTileDraft = {
  readonly kind: EventKind;
  readonly dataset: string;
  readonly title: string;
  readonly hideTitle: boolean;
  /** A funnel's steps, or retention's starting then returning event. */
  readonly steps: readonly EventStepDraft[];
  readonly window: { readonly amount: number; readonly unit: WindowUnit };
  /** Null is the default, in order. */
  readonly order: "strict" | "any" | null;
  /** A funnel's trend by cohort, or none. */
  readonly by: CohortGrain | null;
  readonly grain: CohortGrain;
  readonly periods: number;
  /** An `inDateRange` value such as "last 90 days", or null while `keptRange` holds the saved one. */
  readonly range: string | null;
  /** A saved tile's time range the presets don't cover, kept as it is. */
  readonly keptRange: readonly Expression[] | null;
  /** A saved tile's other filters, kept as they are. */
  readonly keptFilters: readonly Expression[];
  readonly breakdown: readonly string[];
  readonly breakdownLimit: number | null;
  readonly entity?: string;
  readonly timezone?: string;
};

export const EVENT_RANGES = [
  "last 7 days",
  "last 30 days",
  "last 90 days",
  "last 180 days",
  "last 365 days",
] as const;
export const DEFAULT_RANGE = "last 90 days";
/** The units the editor offers; a saved window in seconds keeps its own. */
export const WINDOW_UNITS: readonly WindowUnit[] = ["minute", "hour", "day", "week"];
export const MAX_STEPS = LIMITS.maxSteps;
export const MIN_STEPS = LIMITS.minSteps;
export const MAX_BREAKDOWN = LIMITS.maxBreakdown;
export const MAX_PERIODS = LIMITS.maxPeriods;
export const MAX_BREAKDOWN_LIMIT = LIMITS.maxBreakdownLimit;
export const DEFAULT_BREAKDOWN_LIMIT = LIMITS.defaultBreakdownLimit;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** The field a step's values are picked from: the event field, or the first property. */
export const stepField = (model: EventDatasetModel) => model.event ?? model.properties[0] ?? "";

const emptyStep = (model: EventDatasetModel, name = ""): EventStepDraft => ({
  name,
  field: stepField(model),
  values: [],
  kept: [],
});

/** A new funnel (two empty steps, a 7-day window) or retention (weekly, 8 periods) over the last 90 days. */
export function emptyEventDraft(
  kind: EventKind,
  dataset: string,
  model: EventDatasetModel,
): EventTileDraft {
  return {
    kind,
    dataset,
    title: "",
    hideTitle: false,
    steps: [emptyStep(model), emptyStep(model)],
    window: { amount: 7, unit: "day" },
    order: null,
    by: null,
    grain: "week",
    periods: 8,
    range: DEFAULT_RANGE,
    keptRange: null,
    keptFilters: [],
    breakdown: [],
    breakdownLimit: null,
  };
}

const referenceName = (expression: Expression): string | null => {
  const left = expression.left as { kind?: unknown; name?: unknown } | undefined;
  return expression.kind === "comparison" &&
    left?.kind === "reference" &&
    typeof left.name === "string"
    ? left.name
    : null;
};

const isScalar = (value: unknown): value is FilterScalar =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

/** The values an `eq` or `in` comparison picks, or null when it's another kind of condition. */
function pickedValues(expression: Expression): FilterScalar[] | null {
  const right = expression.right as { kind?: unknown; value?: unknown } | undefined;
  if (right?.kind !== "literal") return null;
  if (expression.operator === "eq" && isScalar(right.value) && right.value !== null)
    return [right.value];
  if (expression.operator !== "in") return null;
  const list = (right.value as { $hypequery?: { type?: unknown; values?: unknown } } | null)
    ?.$hypequery;
  return list?.type === "array" && Array.isArray(list.values) && list.values.every(isScalar)
    ? [...(list.values as FilterScalar[])]
    : null;
}

/** A saved condition list as a step: the first `eq`/`in` on the step field as its values, the rest kept. */
function stepOf(where: readonly Expression[], model: EventDatasetModel, name = ""): EventStepDraft {
  const wanted = model.event;
  const at = where.findIndex((condition) => {
    const field = referenceName(condition);
    return field !== null && (!wanted || field === wanted) && pickedValues(condition) !== null;
  });
  if (at === -1) return { ...emptyStep(model, name), kept: [...where] };
  return {
    name,
    field: referenceName(where[at]!)!,
    values: pickedValues(where[at]!)!,
    kept: where.filter((_, index) => index !== at),
  };
}

function windowOf(text: string): EventTileDraft["window"] {
  const [amount, unit] = text.split(" ");
  return { amount: Number(amount), unit: (unit ?? "day") as WindowUnit };
}

/** A saved event tile as the editor's draft; nothing the operation holds is lost. */
export function eventDraftOf(tile: EventTile, model: EventDatasetModel): EventTileDraft {
  const { operation } = tile;
  const timeFilters = operation.filters.filter(
    (filter) => referenceName(filter as Expression) === model.time,
  ) as Expression[];
  const keptFilters = operation.filters.filter(
    (filter) => referenceName(filter as Expression) !== model.time,
  ) as Expression[];
  const single = timeFilters.length === 1 ? timeFilters[0]! : null;
  const preset =
    single?.operator === "inDateRange" &&
    typeof (single.right as { value?: unknown } | undefined)?.value === "string"
      ? ((single.right as { value: string }).value as string)
      : null;
  const base = emptyEventDraft(operation.kind, tile.dataset, model);
  const shared = {
    ...base,
    title: tile.title,
    hideTitle: tile.hideTitle ?? false,
    range: preset,
    keptRange: preset === null ? timeFilters : null,
    keptFilters,
    breakdown: [...(operation.breakdown ?? [])],
    breakdownLimit: operation.breakdownLimit ?? null,
    ...(operation.entity ? { entity: operation.entity } : {}),
    ...(operation.timezone ? { timezone: operation.timezone } : {}),
  };
  if (operation.kind === "funnel")
    return {
      ...shared,
      steps: operation.steps.map((step) => stepOf(step.where as Expression[], model, step.name)),
      window: windowOf(operation.window),
      order: operation.order ?? null,
      by: operation.by ?? null,
    };
  return {
    ...shared,
    steps: [
      stepOf(operation.start.where as Expression[], model),
      stepOf(operation.return.where as Expression[], model),
    ],
    grain: operation.grain,
    periods: operation.periods,
  };
}

/** A step's name from its first value: `Signed up` → `signed_up`, unique among `taken`. */
export function stepNameOf(values: readonly FilterScalar[], taken: ReadonlySet<string>): string {
  const slug =
    String(values[0] ?? "step")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 100) || "step";
  const base = /^[a-z_]/.test(slug) ? slug : `step_${slug}`;
  let name = base;
  for (let suffix = 2; taken.has(name); suffix += 1) name = `${base}_${suffix}`;
  return name;
}

/** The step's picked values changed: it takes a name from the first, unless it has one of its own. */
export function withStepValues(
  draft: EventTileDraft,
  index: number,
  values: readonly FilterScalar[],
): EventTileDraft {
  const taken = new Set(draft.steps.flatMap((step, at) => (at === index ? [] : [step.name])));
  return {
    ...draft,
    steps: draft.steps.map((step, at) => {
      if (at !== index) return step;
      // A name derived from the old values follows the new ones; a saved, unrelated name stays.
      const derived = !step.name || step.name === stepNameOf(step.values, taken);
      return {
        ...step,
        values,
        name: derived && values.length ? stepNameOf(values, taken) : step.name,
      };
    }),
  };
}

const conditionsOf = (step: EventStepDraft): Expression[] => [
  ...(step.values.length
    ? [
        comparisonFilter(
          step.field,
          step.values.length === 1 ? "eq" : "in",
          step.values.length === 1 ? step.values[0]! : step.values,
        ) as unknown as Expression,
      ]
    : []),
  ...step.kept,
];

/** A breakdown field may not reuse a column the result always has. */
export const reservedColumns = (kind: EventKind): ReadonlySet<string> =>
  kind === "funnel" ? PROTOCOL_FUNNEL_COLUMNS : PROTOCOL_RETENTION_COLUMNS;

/** What the draft is missing before it can run, in words; null when it's ready. */
export function eventDraftProblem(draft: EventTileDraft): string | null {
  if (draft.range === null && !draft.keptRange?.length) return "Pick a date range.";
  const empty = draft.steps.findIndex((step) => conditionsOf(step).length === 0);
  if (empty !== -1)
    return draft.kind === "funnel"
      ? `Pick an event for step ${empty + 1}.`
      : `Pick the ${empty === 0 ? "starting" : "returning"} event.`;
  if (draft.kind === "funnel") {
    if (draft.steps.length < MIN_STEPS) return `A funnel needs at least ${MIN_STEPS} steps.`;
    if (!Number.isInteger(draft.window.amount) || draft.window.amount < 1)
      return "The window is a whole number of at least 1.";
    const window = parseProtocolEventWindow(`${draft.window.amount} ${draft.window.unit}`);
    if (!window || window.milliseconds > LIMITS.maxWindowMilliseconds)
      return "The window can be at most 365 days.";
  } else if (!Number.isInteger(draft.periods) || draft.periods < 1 || draft.periods > MAX_PERIODS)
    return `Periods is a whole number from 1 to ${MAX_PERIODS}.`;
  if (
    draft.breakdownLimit !== null &&
    (!Number.isInteger(draft.breakdownLimit) ||
      draft.breakdownLimit < 1 ||
      draft.breakdownLimit > MAX_BREAKDOWN_LIMIT)
  )
    return `Show the largest 1 to ${MAX_BREAKDOWN_LIMIT} groups.`;
  return null;
}

/** The saved operation, as chat's `run_event_analysis` sends it, or the reason it can't be built. */
export function eventOperationOf(
  draft: EventTileDraft,
  model: EventDatasetModel,
): { readonly operation: EventOperation } | { readonly problem: string } {
  const problem = eventDraftProblem(draft);
  if (problem) return { problem };
  const range =
    draft.range !== null
      ? [comparisonFilter(model.time, "inDateRange", draft.range) as unknown as Expression]
      : (draft.keptRange ?? []);
  const shared = {
    filters: [...range, ...draft.keptFilters],
    ...(draft.entity ? { entity: draft.entity } : {}),
    ...(draft.breakdown.length ? { breakdown: [...draft.breakdown] } : {}),
    ...(draft.breakdown.length && draft.breakdownLimit !== null
      ? { breakdownLimit: draft.breakdownLimit }
      : {}),
    ...(draft.timezone ? { timezone: draft.timezone } : {}),
  };
  const taken = new Set<string>();
  const candidate =
    draft.kind === "funnel"
      ? {
          kind: "funnel" as const,
          steps: draft.steps.map((step) => {
            const name =
              IDENTIFIER.test(step.name) && !taken.has(step.name)
                ? step.name
                : stepNameOf(step.values, taken);
            taken.add(name);
            return { name, where: conditionsOf(step) };
          }),
          window: `${draft.window.amount} ${draft.window.unit}`,
          ...(draft.order ? { order: draft.order } : {}),
          ...(draft.by ? { by: draft.by } : {}),
          ...shared,
        }
      : {
          kind: "retention" as const,
          start: { where: conditionsOf(draft.steps[0]!) },
          return: { where: conditionsOf(draft.steps[1]!) },
          grain: draft.grain,
          periods: draft.periods,
          ...shared,
        };
  try {
    validateProtocolEventOperation({ ...candidate, dataset: draft.dataset });
  } catch (error) {
    if (error instanceof ProtocolExpressionError)
      return { problem: `The ${draft.kind} isn't valid (${error.code} at ${error.path}).` };
    throw error;
  }
  const parsed = eventOperationSchema.safeParse(candidate);
  return parsed.success
    ? { operation: parsed.data }
    : { problem: `The ${draft.kind} is too large.` };
}

const valueText = (values: readonly FilterScalar[]) =>
  values.length ? values.map(String).join(" or ") : "…";

/** A title for the tile when none is typed: "Funnel: signup → first query", "Retention: signup → login". */
export function suggestedEventTitle(draft: EventTileDraft): string {
  const names = draft.steps.map((step) =>
    step.values.length ? valueText(step.values) : step.name || "…",
  );
  const title =
    draft.kind === "funnel"
      ? `Funnel: ${names.join(" → ")}`
      : `Retention: ${names[0]} → ${names[1]}`;
  return title.slice(0, 120);
}

/** The tile the draft saves, the same shape chat's "Add to dashboard" pins; keeps a saved tile's layout. */
export function eventTileOf(
  draft: EventTileDraft,
  model: EventDatasetModel,
  saved?: Pick<EventTile, "layout">,
): { readonly tile: Omit<EventTile, "id"> } | { readonly problem: string } {
  const built = eventOperationOf(draft, model);
  if ("problem" in built) return built;
  return {
    tile: {
      title: (draft.title.trim() || suggestedEventTitle(draft)).slice(0, 120),
      ...(draft.hideTitle ? { hideTitle: true } : {}),
      dataset: draft.dataset,
      operation: built.operation,
      ...(saved?.layout ? { layout: saved.layout } : {}),
    },
  };
}

/** The properties a breakdown may use: the dataset's, less the columns the result always has. */
export const breakdownOptions = (kind: EventKind, model: EventDatasetModel) =>
  model.properties.filter((name) => !reservedColumns(kind).has(name) && IDENTIFIER.test(name));
