// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MODEL_PANEL_KEY, useResizablePanel } from "./use-resizable-panel";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function Panel() {
  const { container, handle } = useResizablePanel();
  return (
    <div ref={container}>
      <div {...handle} />
    </div>
  );
}

it("reports a height within the bounds it names, even one stored in a taller window", () => {
  window.localStorage.setItem(MODEL_PANEL_KEY, "2000");
  render(<Panel />);
  const separator = screen.getByRole("separator");
  const value = (name: string) => Number(separator.getAttribute(`aria-value${name}`));
  Object.defineProperty(separator.parentElement!, "clientHeight", { value: 600 });
  fireEvent.focus(separator);
  expect(value("max")).toBe(460);
  expect(value("now")).toBe(460);
  fireEvent.keyDown(separator, { key: "End" });
  expect(value("now")).toBe(value("min"));
  fireEvent.keyDown(separator, { key: "ArrowUp" });
  expect(value("now")).toBe(value("min") + 24);
});
