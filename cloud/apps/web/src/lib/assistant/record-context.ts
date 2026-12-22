import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";

import type { ChatMode } from "./chat-types";
import type { ThreadEntry } from "./threads";
import { ledgerMeasureConfidence } from "@/lib/semantic-draft/ledger/measure-confidence-ledger";
import type { TurnRecordContext } from "@/lib/chat-record/model";
import { jsonHash, shortHash } from "@/lib/chat-record/values";

/*
 * What an app chat turn adds to its turn record's context: the
 * history window and the mode's business context, ledger and caller.
 */

/**
 * The history the model was sent: how many messages, the compactions, a hash
 * of the summary when the transcript opens with one, and which earlier turns
 * (by index among the thread's turns) were still in the window: those after
 * the last compaction marker.
 */
export function historyWindow(input: {
  readonly messages: readonly BetaMessageParam[];
  readonly entries: readonly ThreadEntry[];
  readonly contextTokens: number;
  readonly compactions: number;
  readonly compactedNow?: boolean;
}): NonNullable<TurnRecordContext["history"]> {
  let turn = 0;
  let inWindow: number[] = [];
  for (const entry of input.entries) {
    if (entry.kind === "compaction") {
      inWindow = [];
      continue;
    }
    if (entry.kind === "turn") {
      inWindow.push(turn);
      turn += 1;
    }
  }
  const first = input.messages[0];
  const summary =
    input.compactions > 0 && first
      ? typeof first.content === "string"
        ? first.content
        : JSON.stringify(first.content)
      : null;
  return {
    messages: input.messages.length,
    contextTokens: input.contextTokens,
    compactions: input.compactions,
    ...(input.compactedNow ? { compactedNow: true } : {}),
    ...(summary ? { summaryHash: shortHash(summary) } : {}),
    turnsInWindow: inWindow,
  };
}

/** The turn's index among the thread's turns: how many came before it. */
export const turnIndexOf = (entries: readonly ThreadEntry[]) =>
  entries.filter((entry) => entry.kind === "turn").length;

/** What an app chat's mode adds: the business context, ledger and who is asking. */
export function modeContext(mode: ChatMode): TurnRecordContext {
  if (mode.kind === "embed") return {};
  if (mode.kind === "draft")
    return {
      ...(mode.allCustomers === undefined ? {} : { allCustomers: mode.allCustomers }),
    };
  const ledger = mode.ledger ?? [];
  return {
    ...(mode.dashboard ? { dashboard: mode.dashboard } : {}),
    ...(mode.modelChanges ? { modelChanges: mode.modelChanges } : {}),
    ...(mode.allCustomers === undefined ? {} : { allCustomers: mode.allCustomers }),
    businessContext: { hash: jsonHash(mode.businessProfile) },
    ledger: {
      hash: jsonHash(ledger),
      entries: ledger.length,
      measures: ledgerMeasureConfidence(ledger, mode.contract).map((measure) => ({
        dataset: String(measure.dataset),
        measure: String(measure.measure),
        level: measure.level,
      })),
    },
  };
}
