// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DashboardFilterOption } from "@/lib/dashboards/tile-query";
import { ValueList, type FilterValue } from "@hypequery/embed/internal/dashboard";

afterEach(cleanup);

const customer: DashboardFilterOption = {
  name: "customer",
  label: "Customer",
  operators: ["eq", "in"],
  type: "string",
  field: "customer",
  searchable: true,
};

/** The top 100 customers by orders, as the list opens with. */
const top = Array.from({ length: 100 }, (_, index) => ({
  value: `Top ${index}`,
  count: 1000 - index,
}));

function setup(opened: readonly FilterValue[]) {
  const loadValues = vi.fn((_name: string, _signal: AbortSignal, search?: string) =>
    Promise.resolve(search ? [{ value: "Zephyr Logistics", count: 3 }] : (opened as FilterValue[])),
  );
  const onToggle = vi.fn();
  render(
    <ValueList
      option={customer}
      chip={{ filter: "customer", operator: "in", values: [] }}
      loadValues={loadValues}
      onToggle={onToggle}
      onDone={() => undefined}
    />,
  );
  return { loadValues, onToggle, user: userEvent.setup() };
}

describe("a filter's value list", () => {
  it("searches the server for values beyond the 100 it opened with", async () => {
    const { loadValues, onToggle, user } = setup(top);
    expect(await screen.findByRole("option", { name: /Top 0/ })).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search Customer values" }), "Zeph");
    const found = await screen.findByRole("option", { name: /Zephyr Logistics/ });
    // Once, after typing pauses, not per key.
    expect(loadValues.mock.calls.filter(([, , search]) => search)).toEqual([
      ["customer", expect.any(AbortSignal), "Zeph"],
    ]);
    await user.click(found);
    expect(onToggle).toHaveBeenCalledWith("Zephyr Logistics");
  });

  it("filters a whole list in place, without asking the server", async () => {
    const { loadValues, user } = setup(top.slice(0, 3));
    await screen.findByRole("option", { name: /Top 2/ });
    await user.type(screen.getByRole("searchbox", { name: "Search Customer values" }), "Top 1");
    await new Promise((resolve) => setTimeout(resolve, 400));
    // An exact match, so no "Add" row either.
    expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual(["Top 1999"]);
    expect(loadValues).toHaveBeenCalledTimes(1);
  });
});
