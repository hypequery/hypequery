// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cartesianLayout } from "../../charts";
import type { ChartSpec } from "../lib/document";
import { TileDisplayOptions } from "./display-controls";
import { defaultReferenceLabel } from "./reference-lines-option";
import type { ChartLook } from "./tile-draft";

/* The Display tab's reference lines: targets and averages saved as `chart.referenceLines`. */

afterEach(cleanup);
// Radix Select needs these, and jsdom has neither.
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

const fieldLabels = { revenue: "Revenue", orders: "Orders", region: "Region" };
const bar: ChartSpec = { type: "bar", x: "region", y: ["revenue", "orders"] };

/** The Display tab over a look it keeps, as the tile editor's draft does; `saved()` reads it. */
function open(chart: ChartSpec = bar, initial: ChartLook = {}) {
  let look = initial;
  function Harness() {
    const [state, setState] = useState(initial);
    return (
      <TileDisplayOptions
        chart={{ ...chart, ...state, type: chart.type }}
        preview={{ chart: { ...chart, ...state, type: chart.type }, rows: null }}
        look={state}
        onLook={(next) => {
          look = next;
          setState(next);
        }}
        fieldLabels={fieldLabels}
        modelFormats={{}}
        seriesNames={[]}
      />
    );
  }
  render(<Harness />);
  return { saved: () => look.referenceLines };
}

const section = () => screen.getByRole("group", { name: "Reference lines" });
const actor = () => userEvent.setup({ delay: null });
async function pick(user: ReturnType<typeof actor>, select: string, option: string) {
  await user.click(within(section()).getByRole("combobox", { name: select }));
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("reference lines in the Display tab", { timeout: 30_000 }, () => {
  it("adds a target with a label", async () => {
    const user = actor();
    const { saved } = open();
    await user.click(within(section()).getByRole("button", { name: "Add line" }));
    // A fixed line isn't saved until it has a value.
    expect(saved()).toBeUndefined();
    await user.type(
      within(section()).getByRole("textbox", { name: "Reference line 1 value" }),
      "100",
    );
    await user.type(
      within(section()).getByRole("textbox", { name: "Reference line 1 label" }),
      "Target",
    );
    expect(saved()).toEqual([{ value: 100, label: "Target" }]);
  });

  it("adds a measure's average, named as the chart names it", async () => {
    const user = actor();
    const { saved } = open(bar, { referenceLines: [{ value: 100, label: "Target" }] });
    await user.click(within(section()).getByRole("button", { name: "Add line" }));
    await pick(user, "Reference line 2 kind", "Average of");
    // A column's line starts on the first measure.
    expect(saved()).toEqual([
      { value: 100, label: "Target" },
      { field: "revenue", aggregate: "avg" },
    ]);
    const label = within(section()).getByRole("textbox", { name: "Reference line 2 label" });
    expect(label.getAttribute("placeholder")).toBe("Average Revenue");
    await pick(user, "Reference line 2 column", "Orders");
    expect(saved()![1]).toEqual({ field: "orders", aggregate: "avg" });
    expect(label.getAttribute("placeholder")).toBe("Average Orders");
  });

  it("reopens saved lines to edit and remove them", async () => {
    const user = actor();
    const { saved } = open(bar, {
      referenceLines: [
        { value: 100, label: "Target" },
        { field: "revenue", aggregate: "median" },
      ],
    });
    const value = within(section()).getByRole("textbox", {
      name: "Reference line 1 value",
    }) as HTMLInputElement;
    expect(value.value).toBe("100");
    expect(
      within(section()).getByRole("combobox", { name: "Reference line 2 kind" }).textContent,
    ).toBe("Median of");
    await user.clear(value);
    await user.type(value, "250");
    expect(saved()![0]).toEqual({ value: 250, label: "Target" });

    await user.click(within(section()).getByRole("button", { name: "Remove reference line 1" }));
    expect(saved()).toEqual([{ field: "revenue", aggregate: "median" }]);
    await user.click(within(section()).getByRole("button", { name: "Remove reference line 1" }));
    // None left: the key goes, rather than an empty list.
    expect(saved()).toBeUndefined();
  });

  it("takes up to five lines", async () => {
    const user = actor();
    open(bar, { referenceLines: [1, 2, 3, 4].map((value) => ({ value })) });
    const add = within(section()).getByRole("button", { name: "Add line" }) as HTMLButtonElement;
    expect(add.disabled).toBe(false);
    await user.click(add);
    expect(add.disabled).toBe(true);
    // Its reason shows on hover, not as a line of text.
    expect(add.title).toBe("A chart takes up to 5 lines.");
  });

  it("shows only for the charts that draw them", () => {
    for (const type of ["line", "area", "bar", "stacked-bar", "combo"] as const) {
      open({ ...bar, type });
      expect(screen.queryByRole("group", { name: "Reference lines" }), type).not.toBeNull();
      cleanup();
    }
    for (const type of ["kpi", "pie", "donut", "funnel", "heatmap", "pivot", "table"] as const) {
      open({ ...bar, type });
      expect(screen.queryByRole("group", { name: "Reference lines" }), type).toBeNull();
      cleanup();
    }
  });

  it("names a column's line as the chart labels it", () => {
    const spec: ChartSpec = { ...bar, labels: { revenue: "Revenue" } };
    const rows = [
      { region: "EMEA", revenue: 1200, orders: 3 },
      { region: "AMER", revenue: 800, orders: 5 },
    ];
    for (const aggregate of ["avg", "min", "max", "median"] as const) {
      const drawn = cartesianLayout(
        { ...spec, referenceLines: [{ field: "revenue", aggregate }] },
        rows,
        undefined,
      ).references[0]!.label;
      const named = defaultReferenceLabel(
        { kind: aggregate, field: "revenue" },
        (field) => spec.labels![field]!,
      );
      expect(drawn.startsWith(`${named} `), aggregate).toBe(true);
    }
  });
});
