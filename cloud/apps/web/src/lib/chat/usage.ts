import type Anthropic from "@anthropic-ai/sdk";
import type {
  BetaCompactionIterationUsage,
  BetaMessageParam,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { MeteredResponse } from "@/lib/billing/ai-credit";
import { BETAS, THINKING, type ChatSetup } from "./types";
import { weightedTokens } from "./tokens";

export { contextTokensOf, weightedTokens, withoutDeclinedPartial } from "./tokens";

/** A compaction bills as iterations; the top-level counts are zero. */
function compactionUsage(usage: BetaUsage) {
  const parts = (usage.iterations ?? []).filter(
    (part): part is BetaCompactionIterationUsage => part.type === "compaction",
  );
  return {
    weighted: parts.reduce((total, part) => total + weightedTokens(part), 0),
    output: parts.reduce((total, part) => total + part.output_tokens, 0),
  };
}

export class CompactionError extends Error {
  constructor(message = "The conversation could not be summarized. Try again.") {
    super(message);
  }
}

/**
 * On-demand compaction: the model summarizes the whole transcript, with the
 * chat's own system prompt and tools, into one signed block that replaces it.
 * The summary spends AI credit like any reply (`meter`); `countTokens`, given
 * weighted tokens, counts it against a token cap where the surface has one.
 */
export async function compactMessages(input: {
  readonly client: Pick<Anthropic, "beta">;
  readonly model: string;
  readonly system: ChatSetup["system"];
  readonly tools: ChatSetup["tools"];
  readonly messages: BetaMessageParam[];
  readonly countTokens?: (tokens: number) => Promise<unknown>;
  /** Records the summary's provider cost as AI credit. Must not throw. */
  readonly meter?: (response: MeteredResponse) => Promise<void>;
  readonly signal?: AbortSignal;
}): Promise<{ messages: BetaMessageParam[]; contextTokens: number }> {
  const stream = input.client.beta.messages.stream(
    {
      model: input.model,
      // Caps the summary and any thinking before it.
      max_tokens: 24_000,
      betas: BETAS,
      thinking: THINKING,
      output_config: { effort: "medium" },
      tools: input.tools,
      system: input.system,
      messages: input.messages,
      compaction: { type: "summarize" },
    },
    { signal: input.signal },
  );
  let message: Awaited<ReturnType<typeof stream.finalMessage>> | undefined;
  try {
    message = await stream.finalMessage();
  } finally {
    const usage = message?.usage ?? stream.currentMessage?.usage;
    if (usage) {
      // The summary bills as compaction iterations, which AI credit prices one by one.
      const id = message?.id ?? stream.currentMessage?.id;
      if (input.meter)
        await input
          .meter({ ...(id ? { id } : {}), model: input.model, usage })
          .catch(() => undefined);
      if (input.countTokens) await input.countTokens(compactionUsage(usage).weighted);
    }
  }
  const block = message.content[0];
  if (message.stop_reason !== "compaction" || block?.type !== "compaction" || !block.content)
    throw new CompactionError();
  const { output } = compactionUsage(message.usage);
  return {
    // The block goes first, exactly as returned, on every later request.
    messages: [{ role: "assistant", content: [block] }],
    contextTokens: output,
  };
}
