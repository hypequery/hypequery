// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { compareSortValues, useStableSort, type SortState } from "./use-stable-sort";

type Row = { name: string; size?: number };
const rows: Row[] = [{ name: "m10", size: 1 }, { name: "m2" }, { name: "b", size: 5 }];
const options = (sorting: SortState, frozen = false) => ({
  sorting,
  frozen,
  key: (row: Row) => row.name,
  value: (row: Row, id: string) => row[id as keyof Row],
});

describe("client-side sorting for edited tables", () => {
  it("sorts text naturally, numbers by value, blanks last either way round", () => {
    expect([..."m10 m2 b".split(" ")].sort(compareSortValues)).toEqual(["b", "m2", "m10"]);
    const { result, rerender } = renderHook(
      ({ sorting }) => useStableSort(rows, options(sorting)),
      {
        initialProps: { sorting: [{ id: "size", desc: false }] as SortState },
      },
    );
    expect(result.current.map((row) => row.name)).toEqual(["m10", "b", "m2"]);
    rerender({ sorting: [{ id: "size", desc: true }] });
    expect(result.current.map((row) => row.name)).toEqual(["b", "m10", "m2"]);
    rerender({ sorting: [] });
    expect(result.current.map((row) => row.name)).toEqual(["m10", "m2", "b"]);
  });

  it("holds the order while a row is edited, with a new row at the end", () => {
    const sorting: SortState = [{ id: "name", desc: false }];
    const { result, rerender } = renderHook(
      ({ data, frozen }) => useStableSort(data, options(sorting, frozen)),
      { initialProps: { data: rows, frozen: false } },
    );
    expect(result.current.map((row) => row.name)).toEqual(["b", "m2", "m10"]);
    // While an editor is open rows keep their place, and a new row waits at the end.
    const edited = [{ name: "m10" }, { name: "m2" }, { name: "b" }, { name: "a_new" }];
    rerender({ data: edited, frozen: true });
    expect(result.current.map((row) => row.name)).toEqual(["b", "m2", "m10", "a_new"]);
    rerender({ data: edited, frozen: false });
    expect(result.current.map((row) => row.name)).toEqual(["a_new", "b", "m2", "m10"]);
  });
});
