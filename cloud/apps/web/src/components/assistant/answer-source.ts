import type { AnswerRows, AnswerSource } from "@hypequery/embed/internal/ui";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";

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
    const { downloadFile } = await import("@/lib/client/download-file");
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
  const rowsFrom = (path: string, failed: string) => async (body: unknown, signal: AbortSignal) => {
    const response = await draftFetch(draftId, path, { method: "POST", json: body, signal });
    // The gateway request behind this card's rows, or its refusal.
    const requestId = response.headers.get("x-hypequery-request-id") ?? undefined;
    if (!response.ok)
      throw Object.assign(new Error(await errorOf(response, failed)), {
        ...(requestId ? { requestId } : {}),
      });
    const { rows } = (await response.json()) as { rows?: Record<string, unknown>[] };
    if (!Array.isArray(rows)) throw new Error(failed);
    return { rows, ...(requestId ? { requestId } : {}) };
  };
  const eventRows = rowsFrom("/api/assistant/event-answers", "The analysis could not run.");
  return {
    // AN-V3: a funnel or retention card, on the same release as the query cards.
    runEventOperation: (dataset, operation, signal) => eventRows({ dataset, operation }, signal),
    runQuery: async (dataset, query, signal) => {
      const response = await draftFetch(draftId, "/api/assistant/answers", {
        method: "POST",
        json: { dataset, query },
        signal,
      });
      // The gateway request behind this card's rows, or its refusal.
      const requestId = response.headers.get("x-hypequery-request-id") ?? undefined;
      if (!response.ok) {
        // Which limit refused it, and whether a second try can pass (a busy ClickHouse).
        const said = (await response
          .clone()
          .json()
          .catch(() => null)) as { code?: unknown; retryable?: unknown } | null;
        throw Object.assign(new Error(await errorOf(response, "The query could not run.")), {
          ...(requestId ? { requestId } : {}),
          ...(typeof said?.code === "string" ? { code: said.code } : {}),
          ...(typeof said?.retryable === "boolean" ? { retryable: said.retryable } : {}),
        });
      }
      const { rows, page } = (await response.json()) as {
        rows?: Record<string, unknown>[];
        page?: AnswerRows["page"];
      };
      if (!Array.isArray(rows)) throw new Error("The query could not run.");
      return { rows, ...(page ? { page } : {}), ...(requestId ? { requestId } : {}) };
    },
  };
}
