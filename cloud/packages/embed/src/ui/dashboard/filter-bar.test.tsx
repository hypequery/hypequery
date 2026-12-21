// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FilterBar } from "./filter-bar";
import type { DashboardFilterOption } from "./lib/tile-query";
import { readView, writeView, type DashboardViewState } from "./lib/view-state";

/* "Any of" groups on the dashboard's filter bar, set as a viewer would and kept in the URL. */

afterEach(cleanup);
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

const options: DashboardFilterOption[] = [
  { name: "plan", label: "Plan", operators: ["eq", "in"], type: "string", field: "plan" },
  { name: "country", label: "Country", operators: ["eq", "in"], type: "string", field: "country" },
];
const values: Record<string, string[]> = { plan: ["Pro", "Free"], country: ["US", "UK"] };
const defaults: DashboardViewState = { filters: [], dateRange: null };

/** The bar over a view kept in a URL query, as the dashboard page keeps it; `url()` reads it. */
function open(search = "") {
  let url = search;
  function Harness() {
    const [query, setQuery] = useState(search);
    const view = readView(new URLSearchParams(query), defaults);
    return (
      <FilterBar
        view={view}
        defaults={defaults}
        groups={[{ dataset: "accounts", options }]}
        options={options}
        dateApplies={false}
        brokenFilters={[]}
        loadValues={(name) =>
          Promise.resolve((values[name] ?? []).map((value) => ({ value, count: null })))
        }
        now={new Date("2026-11-30T00:00:00Z")}
        saving={false}
        onViewChange={(next) => {
          url = writeView(new URLSearchParams(query), next, defaults);
          setQuery(url);
        }}
        shortcuts={false}
      />
    );
  }
  render(<Harness />);
  return { url: () => url };
}

const actor = () => userEvent.setup({ delay: null });

async function pickValue(user: ReturnType<typeof actor>, field: string, value: string) {
  const list = await screen.findByRole("listbox", { name: `${field} values` });
  await user.click(await within(list).findByRole("option", { name: value }));
  await user.keyboard("{Escape}");
}

describe("an any-of group on the filter bar", { timeout: 30_000 }, () => {
  it('sets "plan is Pro or country is US", and reads it back from the URL', async () => {
    const user = actor();
    const { url } = open();
    await user.click(screen.getByRole("button", { name: "Add an any-of filter group" }));
    await user.click(await screen.findByRole("option", { name: "Plan" }));
    await pickValue(user, "Plan", "Pro");
    await user.click(screen.getByRole("button", { name: "Add a condition to group 1" }));
    await user.click(await screen.findByRole("option", { name: "Country" }));
    await pickValue(user, "Country", "US");

    expect(readView(new URLSearchParams(url()), defaults).filters).toEqual([
      {
        any: [
          { filter: "plan", operator: "eq", value: "Pro" },
          { filter: "country", operator: "eq", value: "US" },
        ],
      },
    ]);

    // A reload: the same URL opens the same group, as chips joined by "or".
    cleanup();
    open(url());
    const group = screen.getByRole("group", { name: "Any of group 1" });
    expect(within(group).getByRole("group", { name: "Plan filter" })).toBeTruthy();
    expect(within(group).getByRole("group", { name: "Country filter" })).toBeTruthy();
    expect(within(group).getByText("or")).toBeTruthy();
  });

  it("keeps a group with no value yet on the bar without filtering, and removes it whole", async () => {
    const user = actor();
    const { url } = open();
    await user.click(screen.getByRole("button", { name: "Add an any-of filter group" }));
    await user.click(await screen.findByRole("option", { name: "Plan" }));
    await user.keyboard("{Escape}");
    expect(screen.getByRole("group", { name: "Any of group 1" })).toBeTruthy();
    expect(url()).toBe("");
    await user.click(screen.getByRole("button", { name: "Remove group 1" }));
    expect(screen.queryByRole("group", { name: "Any of group 1" })).toBeNull();
  });

  it("leaves a plain chip on the same filter alone", async () => {
    const user = actor();
    const { url } = open(
      writeView(
        new URLSearchParams(),
        {
          filters: [
            { filter: "plan", operator: "eq", value: "Free" },
            {
              any: [
                { filter: "plan", operator: "eq", value: "Pro" },
                { filter: "country", operator: "eq", value: "US" },
              ],
            },
          ],
          dateRange: null,
        },
        defaults,
      ),
    );
    const group = screen.getByRole("group", { name: "Any of group 1" });
    await user.click(within(group).getByRole("button", { name: "Remove Country filter" }));
    expect(readView(new URLSearchParams(url()), defaults).filters).toEqual([
      { filter: "plan", operator: "eq", value: "Free" },
      { any: [{ filter: "plan", operator: "eq", value: "Pro" }] },
    ]);
  });
});
