import { useState } from "react";

export type SortState = readonly { readonly id: string; readonly desc: boolean }[];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Text by natural order (`m2` before `m10`), numbers and booleans by value; blanks last. */
export function compareSortValues(a: unknown, b: unknown): number {
  const blank = (value: unknown) => value === null || value === undefined || value === "";
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? -1 : 1;
  return collator.compare(String(a), String(b));
}

/**
 * Client-side sorting for tables whose rows are edited in place (the draft's
 * Data Model). Rows sort by `sorting` until `frozen`, e.g. while a row editor
 * is open: then they keep the order they had, so the row being edited doesn't
 * jump as its name changes, and a row added meanwhile sits at the end until
 * the editor closes. Unsorted, rows keep their own order.
 */
export function useStableSort<T>(
  rows: readonly T[],
  {
    sorting,
    frozen,
    key,
    value,
  }: {
    sorting: SortState;
    frozen: boolean;
    key: (row: T) => string;
    value: (row: T, columnId: string) => unknown;
  },
): T[] {
  // The order last shown, kept as state so a frozen render can reuse it.
  const [order, setOrder] = useState<readonly string[]>([]);
  let result: T[];
  if (frozen) {
    const at = new Map(order.map((id, index) => [id, index]));
    result = [...rows].sort((a, b) => (at.get(key(a)) ?? Infinity) - (at.get(key(b)) ?? Infinity));
  } else if (sorting.length) {
    const blank = (v: unknown) => v === null || v === undefined || v === "";
    result = rows
      .map((row, index) => ({ row, index }))
      .sort((a, b) => {
        for (const { id, desc } of sorting) {
          const [left, right] = [value(a.row, id), value(b.row, id)];
          const compared = compareSortValues(left, right);
          if (!compared) continue;
          // Blanks stay last either way round.
          return desc && !blank(left) && !blank(right) ? -compared : compared;
        }
        return a.index - b.index;
      })
      .map(({ row }) => row);
  } else result = [...rows];
  const ids = result.map(key);
  if (ids.length !== order.length || ids.some((id, index) => id !== order[index])) setOrder(ids);
  return result;
}
