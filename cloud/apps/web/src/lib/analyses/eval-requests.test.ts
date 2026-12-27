import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
// The analysis evals are plain modules beside the app; their requests are the app's to accept.
import { QUESTIONS } from "../../../../../evaluation/analysis/questions.mjs";
import { dateContext } from "../../../../../evaluation/analysis/compare.mjs";
import { tileQuerySchema } from "./document";

type Question = {
  readonly id: string;
  readonly dataset?: string;
  readonly request?: (ctx: unknown) => Record<string, unknown>;
};

const ctx: unknown = dateContext(new Date("2026-11-22T00:00:00Z"));
const datasetRequests = (QUESTIONS as unknown as readonly Question[]).flatMap((question) => {
  const request = question.request?.(ctx);
  // Funnels and retention are operations of their own, not dataset queries (AN-V3).
  return request && request.kind === undefined ? [{ question, request }] : [];
});

describe("the analysis evals' requests", () => {
  it.each(datasetRequests.map(({ question, request }) => [question.id, request] as const))(
    "%s is a tile query Core accepts",
    (_id, request) => {
      const parsed = tileQuerySchema.safeParse(request);
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
      expect(() =>
        validateProtocolSemanticQuery(
          { kind: "dataset", dataset: "events", ...request },
          { extension: 2 },
        ),
      ).not.toThrow();
    },
  );
});
