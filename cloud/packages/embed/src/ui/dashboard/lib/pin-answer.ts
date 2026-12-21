import type { Answer } from "../../../protocol";
import type { AnalysisDocument, AnalysisTile } from "./document";
import { withEventTile } from "./event-tile";
import { blankDashboard, withTile } from "./record";

/** What a tile keeps of an answer: the same query and chart, under its title. */
export type PinnedAnswer = Pick<Answer, "title" | "dataset" | "query" | "chart" | "event">;

// The chat's answers are tile queries and charts; the shared UI only types
// them read-only. The API validates the tile again.
const tileOf = (answer: PinnedAnswer): Omit<AnalysisTile, "id"> => ({
  title: answer.title,
  dataset: answer.dataset,
  query: answer.query as AnalysisTile["query"],
  chart: answer.chart as AnalysisTile["chart"],
});

/**
 * The document with the answer added: a funnel or retention answer
 * (AN-V3) as an event tile, anything else as a dataset tile.
 */
export function withAnswer(document: AnalysisDocument, answer: PinnedAnswer): AnalysisDocument {
  return answer.event
    ? withEventTile(document, {
        title: answer.title.slice(0, 120),
        dataset: answer.dataset,
        operation: answer.event.operation,
      })
    : withTile(document, tileOf(answer));
}

/** A new dashboard, titled after the answer, holding it as its first tile. */
export function dashboardOfAnswer(answer: PinnedAnswer): AnalysisDocument {
  return withAnswer(blankDashboard(answer.title), answer);
}
