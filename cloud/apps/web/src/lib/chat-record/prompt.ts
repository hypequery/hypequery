import type { PromptBlock } from "./model";
import { shortHash } from "./values";

/**
 * Which system block is which, by how each starts (`chatSetup` and
 * `embedChatSetup` build them in this order). A block that matches nothing is
 * named by its position, so a new block still gets a hash.
 */
const BLOCK_NAMES: readonly (readonly [string, RegExp])[] = [
  ["onboarding-decisions", /^Recorded onboarding decisions/],
  ["dashboard", /^The user has this dashboard open/],
  ["ledger-caveats", /^Measure confidence and onboarding caveats/],
  ["customers-rule", /^Datasets scoped by customer/],
  ["staging", /^run_query runs on this draft/],
  ["diagnose", /^The member flagged/],
];

/** A hash per system block, so "which prompt produced this" is answerable without storing it. */
export function promptBlocks(system: readonly { readonly text: string }[] | string): PromptBlock[] {
  const blocks = typeof system === "string" ? [{ text: system }] : system;
  return blocks.map((block, index) => ({
    name:
      index === 0
        ? "instructions"
        : (BLOCK_NAMES.find(([, pattern]) => pattern.test(block.text))?.[0] ?? `block-${index}`),
    hash: shortHash(block.text),
    chars: block.text.length,
  }));
}
