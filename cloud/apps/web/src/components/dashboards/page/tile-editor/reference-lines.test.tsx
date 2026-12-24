// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import type { AnalysisTile } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { TileEditor, DashboardSourceProvider } from "@hypequery/embed/internal/dashboard";
import { cloudDashboardSource } from "../cloud-source";

/* Reference lines from the tile editor's Display tab: drawn on the preview, saved, reopened. */

const cloud = cloudDashboardSource(true);
afterEach(cleanup);
// Radix Select needs these, and jsdom has neither.
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
  // jsdom lays nothing out: give the preview's responsive chart a size, so it draws.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = () =>
    ({ x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 220, width: 600, height: 220 }) as DOMRect;
});

const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [{ name: "revenue", label: "Revenue" }],
    dimensions: [{ name: "region", label: "Region", type: "string", joined: false }],
    filters: [],
    timeField: false,
  },
];
const tile: AnalysisTile = {
  id: "t1",
  title: "Revenue by region",
  dataset: "orders",
  query: { dimensions: ["region"], measures: ["revenue"] },
  chart: { type: "bar", x: "region", y: ["revenue"] },
};

function open(initial: AnalysisTile, onSave: (tile: unknown) => void) {
  const runQuery = vi.fn<AnswerSource["runQuery"]>(async () => [
    { region: "EMEA", revenue: 120 },
    { region: "AMER", revenue: 80 },
  ]);
  renderUi(
    <DashboardSourceProvider source={cloud}>
      <TileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        source={{ runQuery }}
        initial={initial}
        onSave={onSave}
      />
    </DashboardSourceProvider>,
  );
}

const section = () => screen.getByRole("group", { name: "Reference lines" });
/** The reference lines on the preview's chart, by their labels (Recharts draws those in a layer of their own). */
function drawn() {
  const preview = screen.getByRole("region", { name: "Preview" });
  const lines = preview.querySelectorAll(".recharts-reference-line line").length;
  const labels = [...preview.querySelectorAll("text.fill-muted-foreground")].map(
    (label) => label.textContent,
  );
  return { lines, labels };
}

describe("reference lines in the tile editor", { timeout: 45_000 }, () => {
  it("adds a target and an average from the Display tab, previews and saves them", async () => {
    const actor = userEvent.setup({ delay: null });
    const onSave = vi.fn();
    open(tile, onSave);
    await actor.click(screen.getByRole("tab", { name: "Display" }));
    await actor.click(within(section()).getByRole("button", { name: "Add line" }));
    await actor.type(
      within(section()).getByRole("textbox", { name: "Reference line 1 value" }),
      "100",
    );
    await actor.type(
      within(section()).getByRole("textbox", { name: "Reference line 1 label" }),
      "Target",
    );
    await actor.click(within(section()).getByRole("button", { name: "Add line" }));
    await actor.click(within(section()).getByRole("combobox", { name: "Reference line 2 kind" }));
    await actor.click(await screen.findByRole("option", { name: "Average of" }));
    await waitFor(() =>
      expect(drawn()).toEqual({ lines: 2, labels: ["Target 100", "Average Revenue 100"] }),
    );

    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    const saved = onSave.mock.lastCall?.[0] as AnalysisTile;
    expect(saved.chart.referenceLines).toEqual([
      { value: 100, label: "Target" },
      { field: "revenue", aggregate: "avg" },
    ]);
  });

  it("reopens saved lines to edit and remove them", async () => {
    const actor = userEvent.setup({ delay: null });
    const reopened = vi.fn();
    const referenceLines = [
      { value: 100, label: "Target" },
      { field: "revenue", aggregate: "avg" as const },
    ];
    open({ ...tile, chart: { ...tile.chart, referenceLines } }, reopened);
    await actor.click(screen.getByRole("tab", { name: "Display" }));
    expect(
      (
        within(section()).getByRole("textbox", {
          name: "Reference line 1 label",
        }) as HTMLInputElement
      ).value,
    ).toBe("Target");
    await actor.click(within(section()).getByRole("button", { name: "Remove reference line 1" }));
    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    expect((reopened.mock.lastCall?.[0] as AnalysisTile).chart.referenceLines).toEqual([
      { field: "revenue", aggregate: "avg" },
    ]);
  });

  it("isn't offered for a table", async () => {
    const actor = userEvent.setup({ delay: null });
    open({ ...tile, chart: { type: "table" } }, vi.fn());
    await actor.click(screen.getByRole("tab", { name: "Display" }));
    expect(screen.queryByRole("group", { name: "Reference lines" })).toBeNull();
  });
});
