import type { ProtocolDatasetSource, ProtocolRowResolution } from "@hypequery/protocol";
import { sourceLabel } from "./dataset-source";

/** The badge on a dataset that reads resolved rows (`rowResolution`). */
export const CURRENT_ROWS_LABEL = "Latest version of each row";

export type ResolvedDataset = {
  readonly source: ProtocolDatasetSource;
  readonly rowResolution?: ProtocolRowResolution;
};

/**
 * Why a dataset's numbers can differ from a plain count of its table, in the
 * member's words: ClickHouse FINAL keeps the latest version of each record
 * (replacing engines) or the rows left after cancellations (collapsing
 * engines). Null when the dataset reads every row as stored.
 */
export function currentRowsExplanation(dataset: ResolvedDataset): string | null {
  const resolution = dataset.rowResolution;
  if (!resolution) return null;
  // Core refuses rowResolution on a SQL source, so this names a table in practice.
  const source = sourceLabel(dataset.source);
  const engine = "engine" in resolution ? resolution.engine : undefined;
  if (engine === "collapsing" || engine === "versioned-collapsing")
    return `${source} records changes as rows that cancel earlier ones. This dataset reads only the records that remain after cancellations.`;
  if (engine === "replacing") {
    const deleted =
      "deletedColumn" in resolution && resolution.deletedColumn
        ? " Records whose latest version is marked deleted are left out."
        : "";
    return `${source} keeps every version of each record. This dataset reads only the latest version, so later corrections replace earlier ones.${deleted}`;
  }
  return `${source} can hold more than one row per record until ClickHouse merges them. This dataset reads only the merged, current rows.`;
}

/** What an answer over a dataset scoped by customer covers in the app (decision 0022). */
export const EVERY_CUSTOMER_NOTE =
  "Every customer: this covers all of your customers' rows unless it's filtered to one.";

type CustomerScopedDataset = {
  readonly tenant?: { readonly kind: string };
  readonly endpoint?: { readonly tenant?: { readonly kind: string } };
};

/**
 * The lines each dataset adds to an app answer's details (the answer card's
 * "How it's calculated" and the turn's query step), keyed by dataset name:
 * how it reads its rows, and, for a dataset scoped by customer, that the
 * answer covers every customer. An app answer over such a dataset only has
 * rows when the member may read across customers; the gateway refuses others.
 */
export function currentRowsAnswerNotes(
  datasets: readonly (ResolvedDataset & CustomerScopedDataset & { readonly name: string })[],
): Record<string, string> {
  const notes: Record<string, string> = {};
  for (const dataset of datasets) {
    const note = currentRowsExplanation(dataset);
    const everyCustomer =
      dataset.tenant?.kind === "required" || dataset.endpoint?.tenant?.kind === "required";
    const lines = [
      ...(note ? [`${CURRENT_ROWS_LABEL}: ${note}`] : []),
      ...(everyCustomer ? [EVERY_CUSTOMER_NOTE] : []),
    ];
    if (lines.length) notes[dataset.name] = lines.join(" ");
  }
  return notes;
}
