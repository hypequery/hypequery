import type { ItemKind, SemanticDiff } from "./diff";

export type RowChange = "added" | "modified";

/** One table's rows against Production: how each changed, and what was removed. */
export type RowChanges = {
  readonly status: (name: string) => RowChange | undefined;
  readonly removed: readonly string[];
};

type TableKind = Exclude<ItemKind, "dataset">;

/**
 * Row states for one dataset's tables, from the semantic diff of Production
 * to the draft (the same diff Review & publish shows in full). A dataset new
 * in the draft marks every row added; a removed one has nothing to show.
 */
export function rowChangesOf(
  diff: SemanticDiff,
  dataset: string,
): Readonly<Record<TableKind, RowChanges>> {
  const datasetAdded = diff.changes.some(
    (change) =>
      change.item === "dataset" && change.dataset === dataset && change.change === "added",
  );
  const forKind = (kind: TableKind): RowChanges => {
    const changes = diff.changes.filter(
      (change) => change.item === kind && change.dataset === dataset,
    );
    const status = new Map<string, RowChange>();
    const removed: string[] = [];
    for (const change of changes)
      if (change.change === "removed") removed.push(change.name);
      else status.set(change.name, change.change);
    return {
      status: (name) => (datasetAdded ? "added" : status.get(name)),
      removed,
    };
  };
  return {
    measure: forKind("measure"),
    dimension: forKind("dimension"),
    filter: forKind("filter"),
    relationship: forKind("relationship"),
  };
}
