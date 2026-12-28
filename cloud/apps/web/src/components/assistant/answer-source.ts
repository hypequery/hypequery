import type { AnswerRows, AnswerSource } from "@hypequery/embed/internal/ui";
import { readAnswer } from "@/lib/dashboards/answer-request";
import { draftFetch } from "@/lib/semantic-draft/client/fetch";

/** The app's answer sources always say which request served the rows. */
type CloudAnswerSource = Omit<AnswerSource, "runQuery"> & {
  readonly runQuery: (...args: Parameters<AnswerSource["runQuery"]>) => Promise<AnswerRows>;
};

/**
 * Answer cards in the app's Production chat: each runs its query on
 * Production as the member, so its numbers always come from the data.
 */
export const productionAnswers: CloudAnswerSource = {
  ...answersFor(null),
  // Tables page and sort on the server, through the dashboards' tile route (Production only).
  runTile: (...args) =>
    import("@/components/dashboards/page/cloud-source").then((m) => m.fetchTile(...args)),
  // An answer's whole result, streamed by the server as a tile would be.
  download: async (answer, format) => {
    const { downloadFile } = await import("@/lib/dashboards/download-result");
    await downloadFile(
      "/api/dashboards/tiles/export",
      {
        format,
        tile: {
          id: "answer",
          title: answer.title.slice(0, 120) || "Answer",
          dataset: answer.dataset,
          query: answer.query,
          chart: answer.chart,
        },
      },
      `answer.${format}`,
    );
  },
};

/**
 * Answer cards in a draft's chat: each runs on the draft's saved staging
 * release as the member, so checking a number never touches Production.
 */
export const draftAnswers = (draftId: string): CloudAnswerSource => answersFor(draftId);

function answersFor(draftId: string | null): CloudAnswerSource {
  const run = async (
    path: string,
    json: unknown,
    signal: AbortSignal,
    failed: string,
  ): Promise<AnswerRows> => {
    const response = await draftFetch(draftId, path, { method: "POST", json, signal });
    const { body, requestId } = await readAnswer<Partial<AnswerRows>>(response, failed);
    if (!Array.isArray(body.rows)) throw new Error(failed);
    return {
      rows: body.rows,
      ...(body.page ? { page: body.page } : {}),
      ...(requestId ? { requestId } : {}),
    };
  };
  return {
    runQuery: (dataset, query, signal) =>
      run("/api/assistant/answers", { dataset, query }, signal, "The query could not run."),
    // AN-V3: a funnel or retention card, on the same release as the query cards.
    runEventOperation: (dataset, operation, signal) =>
      run(
        "/api/assistant/event-answers",
        { dataset, operation },
        signal,
        "The analysis could not run.",
      ),
  };
}
