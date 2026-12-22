import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";

/**
 * Appends the user's text. After a paused turn the transcript already ends
 * with the user's tool results, so the text joins that turn: roles alternate.
 */
export function withUserText(history: BetaMessageParam[], text: string): BetaMessageParam[] {
  const last = history.at(-1);
  if (last?.role !== "user") return [...history, { role: "user", content: text }];
  const content =
    typeof last.content === "string"
      ? [{ type: "text" as const, text: last.content }]
      : last.content;
  return [...history.slice(0, -1), { role: "user", content: [...content, { type: "text", text }] }];
}

/** The visible text of a turn; tool calls, results and thinking are not shown. */
export function textOf(message: BetaMessageParam) {
  if (typeof message.content === "string") return message.content;
  return (message.content ?? [])
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
}
