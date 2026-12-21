// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ChartSpec } from "../../protocol";
import { AnswerChart } from "./answer-chart";

afterEach(cleanup);

const rows = [
  { region: "EU", plan: "pro", revenue: 10 },
  { region: "US", plan: "free", revenue: 7 },
];

function drawn(spec: ChartSpec) {
  const { container } = render(<AnswerChart spec={spec} rows={rows} title="Revenue" />);
  const table = container.querySelector("table")!.classList;
  const frame = container.querySelector("[data-slot=table-container]")!.classList;
  return { table, frame };
}

describe("table borders", () => {
  it("draw a grid as one line per cell edge, framed by the scrolling container", () => {
    const { table, frame } = drawn({
      type: "table",
      additive: ["revenue"],
      table: { border: "grid", totals: "top", frozen: 1 },
    });
    // Separate borders, so the sticky header and frozen columns carry their own lines
    // rather than having the collapsed line painted twice.
    expect(table.contains("border-separate")).toBe(true);
    expect(table.contains("border-collapse")).toBe(false);
    // Each cell draws its right and bottom edge only; the frame draws the outside.
    expect(table.contains("[&_td]:border-r")).toBe(true);
    expect(table.contains("[&_th]:border-b")).toBe(true);
    expect(table.contains("[&_td]:border")).toBe(false);
    expect(table.contains("[&_tr>:last-child]:border-r-0")).toBe(true);
    expect(table.contains("[&_tbody>tr:last-child>td]:border-b-0")).toBe(true);
    expect(frame.contains("border")).toBe(true);
  });

  it("keep rows and none as they were", () => {
    const plain = drawn({ type: "table" });
    expect(plain.table.contains("border-collapse")).toBe(true);
    expect(plain.frame.contains("border")).toBe(false);
    cleanup();
    const none = drawn({ type: "table", table: { border: "none" } });
    expect(none.table.contains("[&_tr]:border-0")).toBe(true);
    expect(none.frame.contains("border")).toBe(false);
  });

  it("draw a pivot as a grid by default", () => {
    const { table, frame } = drawn({ type: "pivot", x: "region", series: "plan", y: ["revenue"] });
    expect(table.contains("border-separate")).toBe(true);
    expect(frame.contains("border")).toBe(true);
  });
});
