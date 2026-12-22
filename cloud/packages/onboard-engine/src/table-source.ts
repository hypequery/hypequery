import type { ProtocolDatasetSource } from "@hypequery/protocol";

/**
 * The table a dataset reads, or undefined for an RFC 0028 SQL source. Onboarding
 * checks profile and probe tables only; SQL-sourced datasets are skipped until
 * drafts support them.
 */
export function tableSourceOf(dataset: {
  readonly source: ProtocolDatasetSource;
}): string | undefined {
  return typeof dataset.source === "string" ? dataset.source : undefined;
}
