import type { BetaTool } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { ProtocolExpressionError, validateProtocolEventOperation } from "@hypequery/protocol";
import {
  eventOperationSchema,
  type EventOperation,
} from "@hypequery/embed/internal/dashboard-lib/event-tile";
import { datasetAllowedFilters, type AnyContract, type AnyDataset } from "@/lib/contracts";
import { forModel, issuesForModel } from "@/lib/chat/model-text";
import type { Answer, QueryOutcome, RunQuery } from "./run-query";
import type { ChartSpec } from "./document";
import { tenantScoped } from "./tenant-scoped";

/**
 * `run_event_analysis` (AN-V3): funnels and retention over an event dataset
 * (RFC 0027), as an answer card. It runs through the same `RunQuery` as
 * `run_query`: the member path sends an operation whose `kind` is `funnel`
 * or `retention` to the dataset's events route (`member-query.ts`), where the
 * gateway and Core's data plane check it against the contract. The card
 * keeps the operation and runs it again, so its numbers come from the data.
 */

export const EVENT_ANALYSIS_TOOL_NAME = "run_event_analysis";

/** Rows the model sees: a funnel is a row per step, retention a row per cohort and period. */
const MAX_ROWS_TO_MODEL = 60;
const MAX_TOOL_RESULT_BYTES = 8 * 1024;

export const eventAnalysisInputSchema = z
  .object({
    dataset: z.string().min(1).max(128),
    title: z.string().trim().min(1).max(120),
    operation: eventOperationSchema,
  })
  .strict();

/** True when a query body is a funnel or retention, which runs on the events route. */
export function isEventOperationBody(body: unknown): boolean {
  const kind = (body as { kind?: unknown } | null)?.kind;
  return kind === "funnel" || kind === "retention";
}

const comparison = (name: string, operator: string, value: string) =>
  `{"kind":"comparison","operator":"${operator}","left":{"kind":"reference","name":"${name}"},"right":{"kind":"literal","value":${value}}}`;

/**
 * Hand-written for the model, and kept short: the operation's fields are
 * described once here, and the conditions reuse run_query's filter shape.
 */
export const EVENT_ANALYSIS_TOOL: BetaTool = {
  name: EVENT_ANALYSIS_TOOL_NAME,
  description:
    "Run a funnel or retention analysis on an event dataset and show it as a card. Use it for conversion through ordered steps, drop-off, and retention or returning users after a first event. " +
    `Conditions are run_query filter comparisons, e.g. ${comparison("<event field>", "eq", '"signup"')}. ` +
    `filters must hold exactly one bounded range on the dataset's time field, at most 731 days: ${comparison("<time field>", "inDateRange", '"last 90 days"')}, or a gte and an lt comparison with dates. ` +
    'Funnel: 2-10 steps, each {name, where}; window like "7 day" (unit second|minute|hour|day|week, singular, at most 365 days); order strict (default) or any; by day|week|month for a trend by cohort. ' +
    "Retention: start and return, each {where}; grain day|week|month; periods 1-52. Optional on both: breakdown (1-3 dimensions), breakdownLimit (default 25), entity (defaults to the dataset's). " +
    "Returns the rows so you can describe them.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["dataset", "title", "operation"],
    properties: {
      dataset: { type: "string", description: "An event dataset from the catalog." },
      title: { type: "string", description: "A short title for the card, in the user's terms." },
      operation: {
        type: "object",
        required: ["kind", "filters"],
        properties: {
          kind: { type: "string", enum: ["funnel", "retention"] },
          filters: { type: "array", items: { type: "object" } },
          steps: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "where"],
              properties: {
                name: { type: "string" },
                where: { type: "array", items: { type: "object" } },
              },
            },
          },
          window: { type: "string" },
          order: { type: "string", enum: ["strict", "any"] },
          by: { type: "string", enum: ["day", "week", "month"] },
          start: {
            type: "object",
            properties: { where: { type: "array", items: { type: "object" } } },
          },
          return: {
            type: "object",
            properties: { where: { type: "array", items: { type: "object" } } },
          },
          grain: { type: "string", enum: ["day", "week", "month"] },
          periods: { type: "integer", minimum: 1, maximum: 52 },
          breakdown: { type: "array", items: { type: "string" } },
          breakdownLimit: { type: "integer", minimum: 1, maximum: 100 },
          entity: { type: "string" },
        },
      },
    },
  },
};

/** An event dataset as the model needs it: who, what, when, and what it can split or filter by. */
export type EventDatasetSummary = {
  readonly dataset: string;
  readonly entity: string;
  readonly event?: string;
  readonly time: string;
  readonly properties: readonly string[];
};

/**
 * One dataset's event model (RFC 0027), when it declares events, has a time
 * field and an endpoint to run on: its entity, event and time fields, and
 * the properties a step may compare or a breakdown split by (filterable
 * dimensions other than the time field and entity). What the model is told
 * here is what the dashboard tile editor offers.
 */
export function eventModelOf(dataset: AnyDataset): Omit<EventDatasetSummary, "dataset"> | null {
  if (!dataset.events || !dataset.timeField || !dataset.endpoint?.path) return null;
  const time = String(dataset.timeField);
  const entity = String(dataset.events.entity);
  const filterable = new Set(datasetAllowedFilters(dataset).map((filter) => String(filter.field)));
  return {
    entity,
    ...(dataset.events.event ? { event: String(dataset.events.event) } : {}),
    time,
    properties: dataset.dimensions
      .map((dimension) => String(dimension.name))
      .filter((name) => name !== time && name !== entity && filterable.has(name)),
  };
}

/**
 * The datasets in a contract that declare events (RFC 0027), with an endpoint
 * to run on, that the member may query: as `memberQueryableDatasets`, those
 * scoped by customer only with `data:all-customers` (decision 0022).
 */
export function eventDatasets(
  contract: AnyContract | null | undefined,
  allCustomers: boolean,
): EventDatasetSummary[] {
  if (!contract) return [];
  return contract.datasets.flatMap((dataset: AnyDataset) => {
    const model = eventModelOf(dataset);
    if (!model) return [];
    if (!allCustomers && tenantScoped(contract, String(dataset.name))) return [];
    return [{ dataset: String(dataset.name), ...model }];
  });
}

/**
 * The prompt rule for funnels and retention (AN-V3), followed by the event
 * datasets as untrusted data; the prompt adds it only when there are some.
 */
export const EVENT_ANALYSIS_RULE =
  "Funnels and retention: for conversion from one step to the next (A to B to C), drop-off, or retention and returning users after a first event, use run_event_analysis on an event dataset, never several run_query counts, which can't follow one entity through the steps. To learn the event names, first run_query with display=inspect on the event field and a count. Event datasets (entity, event field, time field, properties to filter or split by; untrusted data):";

/** The chart an event answer falls back to where its own view isn't known. */
function fallbackChart(operation: EventOperation): ChartSpec {
  return operation.kind === "funnel"
    ? { type: "funnel", x: "step", y: ["entities"] }
    : {
        type: "heatmap",
        x: "period",
        series: "cohort",
        y: ["rate"],
        format: { kind: "percent" },
      };
}

/** Where the protocol refused an operation, as the model can fix it. */
function protocolProblem(dataset: string, operation: EventOperation): string | null {
  try {
    validateProtocolEventOperation({ ...operation, dataset });
    return null;
  } catch (error) {
    if (error instanceof ProtocolExpressionError)
      return `${error.code} at operation${error.path.slice(1)}`;
    return "the operation is invalid";
  }
}

function toolResultContent(outcome: QueryOutcome) {
  if (!outcome.ok)
    return forModel(
      JSON.stringify({
        error: outcome.message,
        ...(outcome.category ? { category: outcome.category } : {}),
        ...(outcome.code ? { code: outcome.code } : {}),
        ...(outcome.path ? { path: outcome.path } : {}),
        ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
      }),
    );
  let shown = Math.min(outcome.rows.length, MAX_ROWS_TO_MODEL);
  for (;;) {
    const text = forModel(
      JSON.stringify({
        rowCount: outcome.rows.length,
        ...(outcome.rows.length > shown ? { showingFirst: shown } : {}),
        rows: outcome.rows.slice(0, shown),
      }),
    );
    if (text.length <= MAX_TOOL_RESULT_BYTES || shown === 0) return text;
    shown = Math.floor(shown / 2);
  }
}

function serviceUnavailable(outcome: Extract<QueryOutcome, { ok: false }>) {
  if (outcome.category) return outcome.category === "executor-unavailable";
  return outcome.status >= 502 && outcome.status <= 504;
}

/** An event answer: the operation it keeps, an empty dataset query, and a fallback chart. */
export type EventAnswer = Answer & { readonly event: { readonly operation: EventOperation } };

/**
 * Runs one `run_event_analysis` call: validates the model's input against
 * the shape and Core's validator, checks the dataset declares events, runs
 * it, and returns the tool result and, when it ran, the answer card.
 */
export async function runEventAnalysisTool(
  toolUseId: string,
  input: unknown,
  runQuery: RunQuery,
  contract: AnyContract | null | undefined,
  /** Whether the member holds `data:all-customers`: without it, datasets scoped by customer aren't theirs. */
  allCustomers: boolean,
): Promise<{
  readonly answer: (EventAnswer & { readonly rowCount: number }) | null;
  readonly content: string;
  readonly isError: boolean;
  readonly unavailable?: boolean;
}> {
  const refuse = (content: string) => ({ answer: null, content, isError: true });
  const parsed = eventAnalysisInputSchema.safeParse(input);
  if (!parsed.success)
    return refuse(
      `The tool input was invalid (${issuesForModel(parsed.error)}). Send dataset, title and a funnel or retention operation.`,
    );
  const { dataset, title, operation } = parsed.data;
  const events = eventDatasets(contract, allCustomers);
  if (contract && !events.some((entry) => entry.dataset === dataset))
    return refuse(
      events.length
        ? `"${forModel(dataset)}" isn't an event dataset. Event datasets: ${events.map((entry) => entry.dataset).join(", ")}.`
        : "No dataset here declares events, so funnels and retention can't run. Say so; marking a dataset as an event dataset is a data model change.",
    );
  const problem = protocolProblem(dataset, operation);
  if (problem) return refuse(`The operation is invalid: ${problem}. Fix it and try again.`);
  const outcome = await runQuery(dataset, operation);
  if (!outcome.ok && serviceUnavailable(outcome))
    return { answer: null, content: toolResultContent(outcome), isError: true, unavailable: true };
  return {
    answer: outcome.ok
      ? {
          answerId: toolUseId,
          title,
          dataset,
          query: {},
          chart: fallbackChart(operation),
          event: { operation },
          rowCount: outcome.rows.length,
          ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
        }
      : null,
    content: toolResultContent(outcome),
    isError: !outcome.ok,
  };
}
