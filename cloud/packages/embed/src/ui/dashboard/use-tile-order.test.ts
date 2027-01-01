// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { landingOver, useTileOrder } from "./use-tile-order";

const tiles = ["a", "b", "c"].map((id) => ({ id }));
const ids = (order: readonly { id: string }[]) => order.map((tile) => tile.id).join("");

it("passes a tile only once the pointer crosses its middle in the direction of travel", () => {
  expect(landingOver(tiles, "a", "c", "before")).toBe(0);
  expect(landingOver(tiles, "a", "c", "after")).toBe(2);
  expect(landingOver(tiles, "c", "b", "after")).toBe(2);
  expect(landingOver(tiles, "c", "b", "before")).toBe(1);
});

it("shows the dragged tile where it would land, and moves it there on drop", () => {
  const onMove = vi.fn();
  const { result } = renderHook(() => useTileOrder(tiles, onMove));
  act(() => result.current.dragOf(tiles[0]!).onStart());
  expect(result.current.dragOf(tiles[0]!).dragging).toBe(true);
  act(() => result.current.dragOf(tiles[1]!).onOver("after"));
  expect(ids(result.current.order)).toBe("bac");
  act(() => result.current.drop());
  expect(onMove).toHaveBeenCalledExactlyOnceWith("a", 1);
  expect(result.current.dragging).toBe(false);
});

it("moves nothing when let go off the grid or back where it was", () => {
  const onMove = vi.fn();
  const { result } = renderHook(() => useTileOrder(tiles, onMove));
  act(() => result.current.dragOf(tiles[0]!).onStart());
  act(() => result.current.dragOf(tiles[2]!).onOver("after"));
  act(() => result.current.dragOf(tiles[0]!).onEnd());
  expect(ids(result.current.order)).toBe("abc");
  act(() => result.current.dragOf(tiles[0]!).onStart());
  act(() => result.current.drop());
  expect(onMove).not.toHaveBeenCalled();
});
