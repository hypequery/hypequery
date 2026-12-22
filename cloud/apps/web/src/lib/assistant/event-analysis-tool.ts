import { eventDatasets, runEventAnalysisTool } from "@/lib/analyses/run-event-analysis";
import type { ChatMode } from "./chat-types";
import { queriedContract, type ToolHandler } from "./tool-run";

/**
 * run_event_analysis (AN-V3): a funnel or retention answer card, run as the
 * member through the same `runQuery` as run_query, on Production or a
 * draft's saved staging release.
 */

const QUERIES_DOWN =
  "The query service is unavailable right now, so no analysis can run. Don't call run_event_analysis or run_query again in this turn. The user already sees a banner saying so: don't explain the outage or apologise, and carry on with anything that doesn't need a query.";

/** Whether the member may query datasets scoped by customer (decision 0022). */
const allCustomersOf = (mode: ChatMode) => "allCustomers" in mode && Boolean(mode.allCustomers);

/** Offered only where the queried release has an event dataset the member may query. */
export const offersEventAnalysis = (mode: ChatMode) =>
  eventDatasets(queriedContract(mode), allCustomersOf(mode)).length > 0;

export const runEventAnalysis: ToolHandler = async (use, mode, context, stage) => {
  const queried = queriedContract(mode);
  const refuse = (content: string, events: { type: "queries-unavailable" }[] = []) => ({
    content,
    isError: true,
    events,
  });
  if (!context.runQuery || !queried) return refuse("Analyses can't run in this chat yet.");
  if (stage.queriesDown) return refuse(QUERIES_DOWN);
  const { answer, content, isError, unavailable } = await runEventAnalysisTool(
    use.id,
    use.input,
    context.runQuery,
    queried,
    allCustomersOf(mode),
  );
  if (unavailable) {
    stage.queriesDown = true;
    return refuse(QUERIES_DOWN, [{ type: "queries-unavailable" }]);
  }
  return {
    content,
    isError,
    events: answer
      ? [
          {
            type: "answer" as const,
            answer: {
              answerId: answer.answerId,
              title: answer.title,
              dataset: answer.dataset,
              query: answer.query,
              chart: answer.chart,
              event: answer.event,
              ...(answer.requestId ? { requestId: answer.requestId } : {}),
            },
          },
        ]
      : [],
  };
};
