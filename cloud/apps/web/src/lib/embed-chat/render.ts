import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { chooseChart } from "@/lib/analyses/chart-rules";
import type { ChartSpec } from "@/lib/analyses/document";
import { storedRunQueryInputSchema } from "@/lib/analyses/run-query";
import { parseStoredJson } from "@/lib/chat/model-text";
import { toolStep } from "@/lib/chat/activity";
import type { QueryFailure } from "@hypequery/embed/internal/protocol";
import { storedFailure, storedRequestId } from "./request-ids";

export type ThreadItem =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "assistant"; readonly text: string }
  | {
      readonly kind: "answer";
      readonly answerId: string;
      readonly title: string;
      readonly dataset: string;
      readonly query: unknown;
      readonly chart: ChartSpec;
      /** The gateway request the assistant's numbers came from, if stored. */
      readonly requestId?: string;
    }
  /** The assistant created or changed one of the end user's dashboards. */
  | {
      readonly kind: "dashboard";
      readonly action: "created" | "updated";
      readonly dashboardId: string;
      readonly title: string;
    }
  /** A query that failed, with why, as its step showed when it ran. */
  | {
      readonly kind: "step";
      readonly label: string;
      readonly ok: false;
      readonly failure: QueryFailure;
    };

/**
 * A stored thread as the end user sees it: their messages, the assistant's
 * text, and an answer card for each query that ran. Thinking, tool inputs
 * that failed and raw tool results (which hold rows) never leave the server;
 * a card re-runs its query to show numbers.
 */
export function renderThread(
  messages: readonly { role: string; content: BetaMessageParam["content"] }[],
) {
  const failed = new Set<string>();
  const failures = new Map<string, QueryFailure>();
  const results = new Map<string, string>();
  const requestIds = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const block of message.content ?? []) {
      if (block.type !== "tool_result") continue;
      const failure = block.is_error ? storedFailure(block) : undefined;
      if (failure) failures.set(block.tool_use_id, failure);
      if (block.is_error) failed.add(block.tool_use_id);
      else if (typeof block.content === "string") results.set(block.tool_use_id, block.content);
      // Independent of the result itself: a result with content keeps both.
      const requestId = storedRequestId(block);
      if (requestId) requestIds.set(block.tool_use_id, requestId);
    }
  }

  const items: ThreadItem[] = [];
  for (const message of messages) {
    const blocks =
      typeof message.content === "string"
        ? [{ type: "text" as const, text: message.content }]
        : (message.content ?? []);
    for (const [index, block] of blocks.entries()) {
      // A user turn's later text blocks are the app's context notes, not the user's words.
      if (block.type === "text" && message.role === "user" && index > 0) continue;
      if (block.type === "text" && block.text.trim()) {
        items.push({ kind: message.role === "user" ? "user" : "assistant", text: block.text });
      } else if (
        block.type === "tool_use" &&
        (block.name === "create_analysis" || block.name === "update_analysis") &&
        !failed.has(block.id)
      ) {
        const saved = parseStoredJson<{ analysisId?: string; title?: string }>(
          results.get(block.id),
        );
        if (saved?.analysisId && saved.title) {
          items.push({
            kind: "dashboard",
            action: block.name === "create_analysis" ? "created" : "updated",
            dashboardId: saved.analysisId,
            title: saved.title,
          });
        }
      } else if (
        block.type === "tool_use" &&
        block.name === "run_query" &&
        failures.has(block.id)
      ) {
        // The step a failed query showed live, from its input and why it failed: never its text.
        const failure = failures.get(block.id);
        const label = toolStep(block.name, block.input, false);
        if (label && failure) items.push({ kind: "step", label, ok: false, failure });
      } else if (block.type === "tool_use" && block.name === "run_query" && !failed.has(block.id)) {
        const input = storedRunQueryInputSchema.safeParse(block.input);
        // An inspect probe only informed the final query: live it shows no card, so neither does a reload.
        if (!input.success || input.data.display === "inspect") continue;
        const requestId = requestIds.get(block.id);
        items.push({
          kind: "answer",
          answerId: block.id,
          title: input.data.title,
          dataset: input.data.dataset,
          query: input.data.query,
          chart: chooseChart(input.data.query, input.data.chart),
          ...(requestId ? { requestId } : {}),
        });
      }
    }
  }
  return items;
}
