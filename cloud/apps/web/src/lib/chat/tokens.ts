import type {
  BetaContentBlock,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";

/**
 * After a server-side fallback mid-output, blocks before the last `fallback`
 * block other than text must not be echoed back or acted on (the declined
 * model's thinking and unfinished tool calls). Otherwise content is unchanged.
 */
export function withoutDeclinedPartial(content: BetaContentBlock[]) {
  const boundary = content.map((block) => block.type).lastIndexOf("fallback");
  if (boundary === -1) return content;
  return content.filter((block, index) => index >= boundary || block.type === "text");
}

/**
 * Tokens counted against the daily cap. Cache reads bill at a tenth of the
 * input price, so they count at that weight, rounded up.
 */
export function weightedTokens(
  usage: Pick<
    BetaUsage,
    "input_tokens" | "output_tokens" | "cache_creation_input_tokens" | "cache_read_input_tokens"
  >,
) {
  return (
    usage.input_tokens +
    usage.output_tokens +
    (usage.cache_creation_input_tokens ?? 0) +
    Math.ceil((usage.cache_read_input_tokens ?? 0) / 10)
  );
}

/** Tokens the context holds after a response: everything sent, plus the reply that is sent next. */
export function contextTokensOf(usage: BetaUsage) {
  return (
    usage.input_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    usage.output_tokens
  );
}
