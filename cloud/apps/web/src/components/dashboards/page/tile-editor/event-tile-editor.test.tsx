// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  AddTileButton,
  DashboardSourceProvider,
  EventTileEditor,
  type DashboardSource,
} from "@hypequery/embed/internal/dashboard";
import type { EventTile } from "@hypequery/embed/internal/dashboard-lib/event-tile";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import type { DashboardDatasetFilters } from "@hypequery/embed/internal/dashboard";

/** Funnels and retention from the dashboard tile editor. */

afterEach(cleanup);
// Radix Select needs these, and jsdom has neither.
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [{ name: "revenue", label: "Revenue" }],
    dimensions: [{ name: "region", label: "Region", type: "string", joined: false }],
    filters: ["region"],
    timeField: true,
  },
  {
    dataset: "activity",
    label: "activity",
    measures: [],
    dimensions: [
      { name: "userId", label: "User", type: "string", joined: false },
      { name: "eventName", label: "Event", type: "string", joined: false },
      { name: "plan", label: "Plan", type: "string", joined: false },
      { name: "occurredAt", label: "Occurred", type: "timestamp", joined: false },
    ],
    filters: ["eventName", "plan"],
    timeField: true,
    events: {
      entity: "userId",
      event: "eventName",
      time: "occurredAt",
      properties: ["eventName", "plan"],
    },
  },
];

const catalog: DashboardDatasetFilters[] = [
  {
    dataset: "activity",
    dateFilter: null,
    countMeasure: null,
    filters: [
      {
        name: "eventName",
        label: "Event",
        operators: ["eq", "in"],
        type: "string",
        field: "eventName",
      },
      { name: "plan", label: "Plan", operators: ["eq"], type: "string", field: "plan" },
    ],
  },
];

const funnelRows = [
  {
    step: "signup",
    step_index: 1,
    entities: 10,
    conversion_from_previous: 1,
    conversion_from_first: 1,
    dropoff: 0,
  },
  {
    step: "query_run",
    step_index: 2,
    entities: 4,
    conversion_from_previous: 0.4,
    conversion_from_first: 0.4,
    dropoff: 6,
  },
];

function makeSource() {
  const runQuery = vi.fn<DashboardSource["answers"]["runQuery"]>(async () => [
    { eventName: "signup" },
    { eventName: "query_run" },
    { eventName: "invite_sent" },
  ]);
  const runEventTile = vi.fn<NonNullable<DashboardSource["runEventTile"]>>(async () => funnelRows);
  const source = {
    runTile: vi.fn(),
    answers: { runQuery },
    read: vi.fn(),
    save: vi.fn(),
    runEventTile,
    canEdit: true,
    canExport: false,
  } as unknown as DashboardSource;
  return { source, runQuery, runEventTile };
}

function render(ui: ReactNode, source: DashboardSource) {
  return renderUi(ui, {
    wrapper: ({ children }) => (
      <DashboardSourceProvider source={source}>{children}</DashboardSourceProvider>
    ),
  });
}

const user = () => userEvent.setup({ delay: null });

/** Opens a step's value list and picks a value from it. */
async function pickValue(actor: ReturnType<typeof user>, step: string, value: string) {
  await actor.click(screen.getByRole("button", { name: new RegExp(`^${step}: `) }));
  const list = await screen.findByRole("listbox", { name: "Event values" });
  await actor.click(await within(list).findByRole("option", { name: value }));
  await actor.click(screen.getByRole("button", { name: "Done" }));
}

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const lastDays = (days: number) => ({
  kind: "comparison",
  operator: "inDateRange",
  left: ref("occurredAt"),
  right: { kind: "literal", value: `last ${days} days` },
});

describe("Add tile with an event dataset", { timeout: 20_000 }, () => {
  it("asks which kind of tile, then builds, previews and saves a funnel", async () => {
    const actor = user();
    const { source, runQuery, runEventTile } = makeSource();
    const onAddEvent = vi.fn(async () => true);
    render(
      <AddTileButton fields={fields} catalog={catalog} onAdd={vi.fn()} onAddEvent={onAddEvent} />,
      source,
    );
    await actor.click(screen.getByRole("button", { name: "Add tile" }));
    const menu = await screen.findByRole("menu", { name: "Tile kind" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Chart", "Funnel", "Retention"]);
    await actor.click(within(menu).getByRole("menuitem", { name: /Funnel/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add funnel" });
    // Only event datasets are offered, so with one there is nothing to pick.
    expect(within(dialog).queryByRole("combobox", { name: "Dataset" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Add tile" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(dialog).getByText("Pick an event for step 1.")).toBeTruthy();

    await pickValue(actor, "Step 1", "signup");
    // The event names come from the dataset, through the viewer's own queries.
    expect(runQuery).toHaveBeenCalledWith(
      "activity",
      expect.objectContaining({ dimensions: ["eventName"] }),
      expect.anything(),
    );
    await pickValue(actor, "Step 2", "query_run");

    // Window: 3 days. Breakdown: plan.
    const window = within(dialog).getByRole("spinbutton", { name: "Window" });
    await actor.clear(window);
    await actor.type(window, "3");
    await actor.click(within(dialog).getByRole("button", { name: "Add breakdown" }));
    await actor.type(
      await screen.findByRole("combobox", { name: "Search breakdown fields" }),
      "Plan",
    );
    await actor.keyboard("{Enter}");

    const expected = {
      kind: "funnel",
      steps: [
        { name: "signup", where: [eq("eventName", "signup")] },
        { name: "query_run", where: [eq("eventName", "query_run")] },
      ],
      window: "3 day",
      filters: [lastDays(90)],
      breakdown: ["plan"],
    };
    // The live preview runs the operation as it stands, not a saved tile.
    await waitFor(() =>
      expect(runEventTile).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ dataset: "activity", operation: expected }),
        expect.anything(),
      ),
    );

    await actor.click(within(dialog).getByRole("button", { name: "Add tile" }));
    await waitFor(() =>
      expect(onAddEvent).toHaveBeenCalledWith({
        title: "Funnel: signup → query_run",
        dataset: "activity",
        operation: expected,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("builds a retention tile from a starting and a returning event", async () => {
    const actor = user();
    const { source } = makeSource();
    const onAddEvent = vi.fn(async () => true);
    render(
      <AddTileButton fields={fields} catalog={catalog} onAdd={vi.fn()} onAddEvent={onAddEvent} />,
      source,
    );
    await actor.click(screen.getByRole("button", { name: "Add tile" }));
    await actor.click(await screen.findByRole("menuitem", { name: /Retention/ }));
    const dialog = await screen.findByRole("dialog", { name: "Add retention" });
    await pickValue(actor, "Starting event", "signup");
    await pickValue(actor, "Returning event", "query_run");
    await actor.click(within(dialog).getByRole("button", { name: "Month" }));
    const periods = within(dialog).getByRole("spinbutton", { name: "Periods" });
    await actor.clear(periods);
    await actor.type(periods, "6");
    await actor.type(within(dialog).getByRole("textbox", { name: "Title" }), "Monthly retention");
    await actor.click(within(dialog).getByRole("button", { name: "Add tile" }));
    await waitFor(() =>
      expect(onAddEvent).toHaveBeenCalledWith({
        title: "Monthly retention",
        dataset: "activity",
        operation: {
          kind: "retention",
          start: { where: [eq("eventName", "signup")] },
          return: { where: [eq("eventName", "query_run")] },
          grain: "month",
          periods: 6,
          filters: [lastDays(90)],
        },
      }),
    );
  });

  it("opens the chart editor straight away without an event dataset or a handler", async () => {
    const actor = user();
    const { source } = makeSource();
    render(<AddTileButton fields={fields} onAdd={vi.fn()} />, source);
    await actor.click(screen.getByRole("button", { name: "Add tile" }));
    expect(await screen.findByRole("dialog", { name: "Add tile" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "Tile kind" })).toBeNull();
  });

  it("says why funnels can't be added once the dashboard has the most", async () => {
    const actor = user();
    const { source } = makeSource();
    render(
      <AddTileButton
        fields={fields}
        onAdd={vi.fn()}
        onAddEvent={vi.fn()}
        eventsDisabledReason="A dashboard takes at most 12 funnels and retention tiles."
      />,
      source,
    );
    await actor.click(screen.getByRole("button", { name: "Add tile" }));
    const funnel = await screen.findByRole("menuitem", { name: /Funnel/ });
    expect(funnel).toHaveProperty("disabled", true);
    expect(funnel.textContent).toContain("at most 12");
  });
});

describe("editing a saved event tile", { timeout: 20_000 }, () => {
  const saved: EventTile = {
    id: "event-1",
    title: "Signup to first query",
    dataset: "activity",
    layout: { w: 4 },
    operation: {
      kind: "funnel",
      steps: [
        { name: "signed_up", where: [eq("eventName", "signup")] },
        { name: "first_query", where: [eq("eventName", "query_run"), eq("plan", "pro")] },
      ],
      window: "7 day",
      filters: [lastDays(30)],
    },
  };

  it("reopens it as saved and saves the change, keeping what it doesn't show", async () => {
    const actor = user();
    const { source } = makeSource();
    const onSave = vi.fn(async () => true);
    render(
      <EventTileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        catalog={catalog}
        initial={saved}
        onSave={onSave}
      />,
      source,
    );
    const dialog = await screen.findByRole("dialog", { name: "Edit funnel" });
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Signup to first query",
    );
    expect(within(dialog).getByRole("button", { name: "Step 1: signup" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Step 2: query_run" })).toBeTruthy();
    // The step's other condition shows as words and stays.
    expect(within(dialog).getByText("and plan = pro")).toBeTruthy();
    expect(within(dialog).getByRole("combobox", { name: "Date range" }).textContent).toBe(
      "Last 30 days",
    );

    const window = within(dialog).getByRole("spinbutton", { name: "Window" });
    await actor.clear(window);
    await actor.type(window, "14");
    await actor.click(within(dialog).getByRole("button", { name: "Save tile" }));
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({
        title: "Signup to first query",
        dataset: "activity",
        layout: { w: 4 },
        operation: { ...saved.operation, window: "14 day" },
      }),
    );
  });

  it("adds, moves and removes funnel steps", async () => {
    const actor = user();
    const { source } = makeSource();
    const onSave = vi.fn(async () => true);
    render(
      <EventTileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        catalog={catalog}
        initial={saved}
        onSave={onSave}
      />,
      source,
    );
    const dialog = await screen.findByRole("dialog", { name: "Edit funnel" });
    // Two steps is the fewest a funnel has.
    expect(within(dialog).getByRole("button", { name: "Remove Step 1" })).toHaveProperty(
      "disabled",
      true,
    );
    await actor.click(within(dialog).getByRole("button", { name: "Step" }));
    await pickValue(actor, "Step 3", "invite_sent");
    await actor.click(within(dialog).getByRole("button", { name: "Move Step 3 up" }));
    await actor.click(within(dialog).getByRole("button", { name: "Remove Step 1" }));
    await actor.click(within(dialog).getByRole("button", { name: "Save tile" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const [tile] = onSave.mock.calls[0]! as unknown as [Omit<EventTile, "id">];
    expect(tile.operation.kind === "funnel" && tile.operation.steps).toEqual([
      { name: "invite_sent", where: [eq("eventName", "invite_sent")] },
      saved.operation.kind === "funnel" ? saved.operation.steps[1] : null,
    ]);
  });

  it("says so when the tile's dataset is no longer an event dataset members can query", async () => {
    const { source } = makeSource();
    render(
      <EventTileEditor
        open
        onOpenChange={() => {}}
        fields={fields.filter((entry) => entry.dataset !== "activity")}
        initial={saved}
        onSave={vi.fn()}
      />,
      source,
    );
    expect(
      await screen.findByText(/"activity" isn't an event dataset members can query/),
    ).toBeTruthy();
  });
});
