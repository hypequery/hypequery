// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import type { AnalysisTile } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { TileEditor, DashboardSourceProvider } from "@hypequery/embed/internal/dashboard";
import { cloudDashboardSource } from "../cloud-source";

/*
 * What the tile editor keeps of a result: Top N values with the rest
 * as Other, Top N per group, conditions on measure results, segments, and
 * with a grain empty periods, the timezone and the time field. Each is built,
 * previewed, saved and reopened.
 */

const cloud = cloudDashboardSource(true);
afterEach(cleanup);
// Radix Select needs these, and jsdom has neither.
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

const accounts: DashboardDatasetFields = {
  dataset: "accounts",
  label: "accounts",
  measures: [
    { name: "accounts", label: "Accounts" },
    { name: "revenue", label: "Revenue" },
  ],
  dimensions: [
    { name: "country", label: "Country", type: "string", joined: false },
    { name: "plan", label: "Plan", type: "string", joined: false },
  ],
  filters: ["country"],
  timeField: true,
  segments: [{ name: "enterprise", label: "Enterprise", description: "100+ seats" }],
  timeKeys: [
    { name: "created_at", label: "Created" },
    { name: "renewed_at", label: "Renewed" },
  ],
};
const plain: DashboardDatasetFields = {
  dataset: "events",
  label: "events",
  measures: [{ name: "events", label: "Events" }],
  dimensions: [{ name: "kind", label: "Kind", type: "string", joined: false }],
  filters: [],
  timeField: true,
};

const tileOf = (query: AnalysisTile["query"], dataset = "accounts"): AnalysisTile => ({
  id: "t1",
  title: "Accounts",
  dataset,
  query,
  chart: { type: "table" },
});

function open(initial: AnalysisTile, fields: DashboardDatasetFields[] = [accounts]) {
  const runQuery = vi.fn<AnswerSource["runQuery"]>(async () => []);
  const onSave = vi.fn();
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
  return { runQuery, onSave };
}

const user = () => userEvent.setup({ delay: null });
/** Saves, and gives the tile saved: reopened, the next test starts from it. */
async function save(actor: ReturnType<typeof user>, onSave: ReturnType<typeof vi.fn>) {
  await actor.click(screen.getByRole("button", { name: "Save tile" }));
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  return onSave.mock.lastCall![0] as Omit<AnalysisTile, "id">;
}
const previewed = (runQuery: ReturnType<typeof open>["runQuery"], query: object) =>
  waitFor(() => expect(runQuery).toHaveBeenLastCalledWith("accounts", query, expect.anything()));
const inputValue = (name: string, scope: HTMLElement = document.body) =>
  (within(scope).getByRole("textbox", { name }) as HTMLInputElement).value;

describe("result controls in the tile editor", { timeout: 45_000 }, () => {
  it("builds top 3 countries per month, previews, saves and reopens it", async () => {
    const actor = user();
    const { runQuery, onSave } = open(
      tileOf({ dimensions: ["country"], measures: ["accounts"], by: "month" }),
    );
    await actor.click(screen.getByRole("button", { name: "Add top N" }));
    await actor.click(await screen.findByRole("menuitem", { name: /^Top per group/ }));
    const query = {
      dimensions: ["country"],
      measures: ["accounts"],
      by: "month",
      orderBy: [
        { field: "period", direction: "asc" },
        { field: "accounts", direction: "desc" },
      ],
      limitBy: { n: 3, by: ["period"] },
    };
    await previewed(runQuery, query);
    const clause = screen.getByRole("group", { name: "Top per group" });
    expect(inputValue("Rows per group", clause)).toBe("3");
    expect(within(clause).getByRole("combobox", { name: "Per group" }).textContent).toBe("Month");
    expect(within(clause).getByRole("combobox", { name: "Ranked by" }).textContent).toBe(
      "Accounts",
    );
    const saved = await save(actor, onSave);
    expect(saved.query).toEqual(query);

    cleanup();
    const reopened = open({ id: "t1", ...saved });
    const again = screen.getByRole("group", { name: "Top per group" });
    expect(inputValue("Rows per group", again)).toBe("3");
    // Four per month instead: the sort stays as it was.
    await actor.clear(within(again).getByRole("textbox", { name: "Rows per group" }));
    await actor.type(within(again).getByRole("textbox", { name: "Rows per group" }), "4");
    await previewed(reopened.runQuery, { ...query, limitBy: { n: 4, by: ["period"] } });
  });

  it("builds top 5 plans by revenue with the rest as Other, and reopens it", async () => {
    const actor = user();
    const { runQuery, onSave } = open(tileOf({ dimensions: ["plan"], measures: ["revenue"] }));
    await actor.click(screen.getByRole("button", { name: "Add top N" }));
    await actor.click(await screen.findByRole("menuitem", { name: /^Top values/ }));
    // Over one group and no grain, the top values are a sort and a row limit.
    await previewed(runQuery, {
      dimensions: ["plan"],
      measures: ["revenue"],
      orderBy: [{ field: "revenue", direction: "desc" }],
      limit: 5,
    });
    await actor.click(screen.getByRole("button", { name: /More options/ }));
    expect(inputValue("Row limit")).toBe("5");

    await actor.click(screen.getByRole("checkbox", { name: "group the rest as Other" }));
    const query = {
      dimensions: ["plan"],
      measures: ["revenue"],
      orderBy: [{ field: "revenue", direction: "desc" }],
      other: { dimension: "plan", n: 5, measure: "revenue" },
    };
    await previewed(runQuery, query);
    expect(inputValue("Row limit")).toBe("");
    const saved = await save(actor, onSave);
    expect(saved.query).toEqual(query);

    cleanup();
    open({ id: "t1", ...saved });
    const clause = screen.getByRole("group", { name: "Top values" });
    expect(inputValue("How many values", clause)).toBe("5");
    expect(
      (
        within(clause).getByRole("checkbox", {
          name: "group the rest as Other",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
  });

  it("keeps the rest as Other over months, where a row limit would cut periods", async () => {
    const actor = user();
    const { runQuery } = open(tileOf({ dimensions: ["plan"], measures: ["revenue"], by: "month" }));
    await actor.click(screen.getByRole("button", { name: "Add top N" }));
    await actor.click(await screen.findByRole("menuitem", { name: /^Top values/ }));
    await previewed(runQuery, {
      dimensions: ["plan"],
      measures: ["revenue"],
      by: "month",
      other: { dimension: "plan", n: 5, measure: "revenue" },
    });
    const other = screen.getByRole("checkbox", { name: "group the rest as Other" });
    expect((other as HTMLInputElement).disabled).toBe(true);
  });

  it("takes Enter in a condition's value as that value, not as Save", async () => {
    const actor = user();
    const { runQuery, onSave } = open(tileOf({ dimensions: ["country"], measures: ["accounts"] }));
    await actor.click(screen.getByRole("button", { name: "Add condition" }));
    const clause = screen.getByRole("group", { name: "Condition on Accounts" });
    await actor.clear(within(clause).getByRole("textbox", { name: "Value" }));
    await actor.type(within(clause).getByRole("textbox", { name: "Value" }), "100{Enter}");
    await previewed(runQuery, {
      dimensions: ["country"],
      measures: ["accounts"],
      having: [{ measure: "accounts", operator: "gt", value: 100 }],
    });
    // The editor stays open with the condition, and nothing saved.
    expect(onSave).not.toHaveBeenCalled();
    expect(inputValue("Value", screen.getByRole("group", { name: "Condition on Accounts" }))).toBe(
      "100",
    );
  });

  it("builds countries with more than 100 accounts, and reopens it", async () => {
    const actor = user();
    const { runQuery, onSave } = open(tileOf({ dimensions: ["country"], measures: ["accounts"] }));
    await actor.click(screen.getByRole("button", { name: "Add condition" }));
    const clause = screen.getByRole("group", { name: "Condition on Accounts" });
    expect(within(clause).getByRole("combobox", { name: "Comparison" }).textContent).toBe(
      "is more than",
    );
    await actor.clear(within(clause).getByRole("textbox", { name: "Value" }));
    await actor.type(within(clause).getByRole("textbox", { name: "Value" }), "100");
    const query = {
      dimensions: ["country"],
      measures: ["accounts"],
      having: [{ measure: "accounts", operator: "gt", value: 100 }],
    };
    await previewed(runQuery, query);
    const saved = await save(actor, onSave);
    expect(saved.query).toEqual(query);

    cleanup();
    const reopened = open({ id: "t1", ...saved });
    const again = screen.getByRole("group", { name: "Condition on Accounts" });
    expect(inputValue("Value", again)).toBe("100");
    // Between two values: the one typed carries over.
    await actor.click(within(again).getByRole("combobox", { name: "Comparison" }));
    await actor.click(await screen.findByRole("option", { name: "is between" }));
    await actor.clear(within(again).getByRole("textbox", { name: "To" }));
    await actor.type(within(again).getByRole("textbox", { name: "To" }), "500");
    await previewed(reopened.runQuery, {
      ...query,
      having: [{ measure: "accounts", operator: "between", value: [100, 500] }],
    });
    await actor.click(within(again).getByRole("button", { name: "Remove condition on accounts" }));
    await previewed(reopened.runQuery, { dimensions: ["country"], measures: ["accounts"] });
  });

  it("sets a segment, empty periods, the timezone and the time field, and reopens them", async () => {
    const actor = user();
    const { runQuery, onSave } = open(tileOf({ measures: ["accounts"], by: "week" }));
    await actor.click(screen.getByRole("tab", { name: /Filters/ }));
    await actor.click(screen.getByRole("button", { name: "Add segment" }));
    await actor.type(
      await screen.findByRole("combobox", { name: "Search segment fields" }),
      "Enterprise",
    );
    await actor.keyboard("{Enter}");

    await actor.click(screen.getByRole("tab", { name: "Data" }));
    await actor.click(screen.getByRole("button", { name: /More options/ }));
    await actor.click(
      screen.getByRole("checkbox", { name: "Show every period, empty ones included" }),
    );
    await actor.click(screen.getByRole("combobox", { name: "Time field" }));
    await actor.click(await screen.findByRole("option", { name: "Renewed" }));
    const zone = screen.getByLabelText("Timezone");
    await actor.type(zone, "Mars/Base");
    expect(screen.getByText(/Use an IANA timezone name/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save tile" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await actor.clear(zone);
    await actor.type(zone, "Europe/Madrid");
    const query = {
      measures: ["accounts"],
      by: "week",
      segments: ["enterprise"],
      timeKey: "renewed_at",
      fill: true,
      timezone: "Europe/Madrid",
    };
    await previewed(runQuery, query);
    const saved = await save(actor, onSave);
    expect(saved.query).toEqual(query);

    cleanup();
    const reopened = open({ id: "t1", ...saved });
    // More options opens with them set.
    expect(
      (
        screen.getByRole("checkbox", {
          name: "Show every period, empty ones included",
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect((screen.getByLabelText("Timezone") as HTMLInputElement).value).toBe("Europe/Madrid");
    expect(screen.getByRole("combobox", { name: "Time field" }).textContent).toBe("Renewed");
    // The time field is the default, which goes unsaid.
    await actor.click(screen.getByRole("combobox", { name: "Time field" }));
    await actor.click(await screen.findByRole("option", { name: "Created" }));
    await actor.click(screen.getByRole("tab", { name: /Filters/ }));
    await actor.click(screen.getByRole("button", { name: "Remove Enterprise" }));
    await previewed(reopened.runQuery, {
      measures: ["accounts"],
      by: "week",
      fill: true,
      timezone: "Europe/Madrid",
    });
  });

  it("offers each only where it can apply", async () => {
    const actor = user();
    open(tileOf({ measures: ["events"] }, "events"), [plain]);
    await actor.click(screen.getByRole("button", { name: "Add top N" }));
    const values = await screen.findByRole("menuitem", { name: /^Top values/ });
    expect((values as HTMLButtonElement).disabled).toBe(true);
    expect(values.textContent).toContain("Pick a group first");
    const perGroup = screen.getByRole("menuitem", { name: /^Top per group/ });
    expect((perGroup as HTMLButtonElement).disabled).toBe(true);
    expect(perGroup.textContent).toContain("Needs two groups");
    await actor.keyboard("{Escape}");
    // No grain: no time options; no segments on the dataset: no segment picker.
    await actor.click(screen.getByRole("button", { name: /More options/ }));
    expect(screen.queryByLabelText("Timezone")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Time field" })).toBeNull();
    await actor.click(screen.getByRole("tab", { name: /Filters/ }));
    expect(screen.queryByRole("button", { name: "Add segment" })).toBeNull();
  });

  it("shows no time field choice on a dataset without alternates", async () => {
    const actor = user();
    open(tileOf({ measures: ["events"], by: "day" }, "events"), [plain]);
    await actor.click(screen.getByRole("button", { name: /More options/ }));
    expect(screen.getByLabelText("Timezone")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Time field" })).toBeNull();
  });
});
