import { resultFields } from "../../../charts/shape";
import { measureColumns, type TileDraft } from "./tile-draft";

/**
 * The draft without a sort on a field no longer picked. A filtered measure keeps
 * its sort while its condition is still to be picked.
 */
export function withPickedSort(draft: TileDraft): TileDraft {
  const picked = new Set([
    ...resultFields(draft),
    ...measureColumns(draft),
    ...draft.filtered.map((entry) => entry.name),
  ]);
  return { ...draft, orderBy: draft.orderBy.filter((order) => picked.has(order.field)) };
}
