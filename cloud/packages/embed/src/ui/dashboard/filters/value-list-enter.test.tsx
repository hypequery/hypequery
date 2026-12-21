// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ValueList } from "./value-list";
import type { DashboardFilterOption } from "../lib/tile-query";

afterEach(cleanup);
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = () => {};
});

const option: DashboardFilterOption = {
  name: "plan",
  label: "Plan",
  operators: ["eq", "in"],
  type: "string",
  field: "plan",
};

describe("Enter in a value list's search", () => {
  it("toggles the value typed exactly, not the first one containing it", async () => {
    const onToggle = vi.fn();
    render(
      <ValueList
        option={option}
        chip={{ filter: "plan", operator: "in", values: [] }}
        loadValues={async () => [
          { value: "Pro Plus", count: 9 },
          { value: "Pro", count: 4 },
        ]}
        onToggle={onToggle}
        onDone={() => {}}
      />,
    );
    await screen.findByText("Pro Plus");
    await userEvent.type(screen.getByLabelText("Search Plan values"), "pro{Enter}");
    expect(onToggle).toHaveBeenCalledWith("Pro");
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
