import type { AnyContract } from "@/lib/contracts";

/**
 * A draft with no datasets yet, in the contract 3 shape drafts are edited in.
 * Typed as either version, as drafts are (`SemanticDraft["contract"]`).
 */
export const EMPTY_CONTRACT: AnyContract = Object.freeze({
  kind: "hypequery-deployment",
  version: 3,
  datasets: [],
});
