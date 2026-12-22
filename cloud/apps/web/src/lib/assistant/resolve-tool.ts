import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import type { Interpretation } from "@/lib/analyses/run-query";
import { jsonHash } from "@/lib/chat-record/values";
import { buildResolverIndex, cachedResolverIndex } from "@/lib/chat-record/resolver/index";
import {
  candidateIds,
  resolutionForModel,
  resolveQuestion,
  RESOLVER_VERSION,
} from "@/lib/chat-record/resolver/resolve";
import type { ChatMode } from "./chat-types";
import { jsonForModel } from "@/lib/chat/model-text";
import type { ToolHandler } from "./tool-run";

/**
 * resolve_question: the question read against the live release's
 * glossary, fields and ledger before any query, deterministically. Scores
 * come from here, never from the model's self-report.
 */
export const RESOLVE_QUESTION_TOOL: Anthropic.Tool = {
  name: "resolve_question",
  description:
    "Match the user's question to the published glossary, measures, dimensions, filters and datasets before you query. Returns each phrase's ranked candidates (id, label, how it matched, match score) and the time words. Cite the candidate ids you use in run_query's interpretation.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      question: { type: "string", description: "The user's question, in their words." },
    },
    required: ["question"],
    additionalProperties: false,
  },
};

const inputSchema = z.object({ question: z.string().trim().min(1).max(2_000) }).strict();

type Published = Extract<ChatMode, { kind: "published" }>;

/** The release's index, cached by release, business context and settled readings. */
export function resolverIndexFor(mode: Published) {
  const key = mode.releaseIdentity
    ? `${mode.releaseIdentity}:${jsonHash(mode.businessProfile)}:${jsonHash(
        (mode.settled ?? []).map((reading) => reading.id),
      )}:${RESOLVER_VERSION}`
    : null;
  return cachedResolverIndex(key, () =>
    buildResolverIndex({
      contract: mode.contract,
      profile: mode.businessProfile,
      ...(mode.ledger ? { ledger: mode.ledger } : {}),
      ...(mode.settled ? { settled: mode.settled } : {}),
    }),
  );
}

export const runResolveQuestion: ToolHandler = async (use, mode, context, stage) => {
  if (mode.kind !== "published")
    return { content: "Not available here.", isError: true, events: [] };
  const input = inputSchema.safeParse(use.input);
  if (!input.success)
    return { content: "Pass the user's question as `question`.", isError: true, events: [] };
  const started = Date.now();
  const resolution = resolveQuestion(resolverIndexFor(mode), input.data.question);
  stage.resolved = new Set([...(stage.resolved ?? []), ...candidateIds(resolution)]);
  context.recordEvent?.("resolver", {
    toolUseId: use.id,
    resolution,
    durationMs: Date.now() - started,
  });
  return { content: jsonForModel(resolutionForModel(resolution)), isError: false, events: [] };
};

/** Whether an interpretation cites only candidates this turn's resolver offered. */
export function checkInterpretation(
  interpretation: Interpretation | undefined,
  resolved: ReadonlySet<string> | undefined,
): { status: "valid" | "invalid" | "absent"; unknownCandidates?: string[] } {
  if (!interpretation) return { status: "absent" };
  const cited = (interpretation.phrases ?? []).flatMap((phrase) =>
    phrase.candidate ? [phrase.candidate] : [],
  );
  const unknown = cited.filter((id) => !resolved?.has(id));
  return unknown.length ? { status: "invalid", unknownCandidates: unknown } : { status: "valid" };
}
