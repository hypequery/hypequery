// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FilterRowForm } from "./filter-row-form";
import type { FilterEdit } from "@/lib/semantic-draft/contract/filter-input";
const initial: FilterEdit = {
  originalName: "by_status",
  name: "by_status",
  field: "status",
  operators: ["eq", "like"],
  label: "Status",
  description: "Orders",
};
const props = {
  initial,
  adding: false,
  fields: [
    { name: "status", type: "string" },
    { name: "id", type: "number" },
  ],
  disabled: false,
  checking: false,
  valid: true,
  datasetIndex: 0,
  rowIndex: 0,
  onChange: () => {},
  onApply: () => {},
  onCancel: () => {},
};
function Harness(input: Partial<React.ComponentProps<typeof FilterRowForm>>) {
  const [value, setValue] = useState(input.initial ?? initial);
  return (
    <FilterRowForm
      {...props}
      {...input}
      initial={value}
      onChange={(patch) => {
        setValue((current) => ({ ...current, ...patch }));
        input.onChange?.(patch);
      }}
    />
  );
}
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);
describe("filter form interactions", () => {
  it("mirrors changes and permits keyboard Apply", async () => {
    const user = userEvent.setup(),
      apply = vi.fn(),
      change = vi.fn();
    render(<Harness onApply={apply} onChange={change} />);
    await user.clear(screen.getByRole("textbox", { name: "Filter label" }));
    await user.type(screen.getByRole("textbox", { name: "Filter label" }), "Order status");
    await user.keyboard("{Enter}");
    expect(apply).toHaveBeenCalledOnce();
    expect(change).toHaveBeenLastCalledWith({ label: "Order status" });
  });
  it("renders typed operator choices as accessible checkboxes", async () => {
    const user = userEvent.setup(),
      change = vi.fn();
    render(<Harness onChange={change} />);
    expect(screen.getByRole("checkbox", { name: "Like pattern (like)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Greater than/ })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "In list (in)" }));
    expect(change).toHaveBeenLastCalledWith({ operators: ["eq", "like", "in"] });
  });
  it("keeps incompatible selected operators visible after source changes so the user can remove them", async () => {
    const user = userEvent.setup(),
      change = vi.fn();
    render(<Harness onChange={change} />);
    await user.click(screen.getByRole("combobox", { name: "Filter source field" }));
    await user.click(await screen.findByRole("option", { name: "id · number" }));
    expect(change).toHaveBeenLastCalledWith({ field: "id", name: "id" });
    const invalid = screen.getByRole("checkbox", { name: "Like pattern (like) · not supported" });
    expect((invalid as HTMLInputElement).checked).toBe(true);
    await user.click(invalid);
    expect(change).toHaveBeenLastCalledWith({ operators: ["eq"] });
  });
  it("associates server operator errors without resetting recovered values and keeps Close available", async () => {
    const user = userEvent.setup(),
      cancel = vi.fn();
    render(
      <Harness
        initial={{ ...initial, label: "Recovered" }}
        valid={false}
        issues={[{ path: "$.datasets[0].filters[0].operators[1]", message: "Invalid operator." }]}
        onCancel={cancel}
      />,
    );
    await screen.findByText("Invalid operator.");
    expect((screen.getByRole("textbox", { name: "Filter label" }) as HTMLInputElement).value).toBe(
      "Recovered",
    );
    expect(
      screen.getByRole("group", { name: "Allowed operators" }).getAttribute("aria-invalid"),
    ).toBe("true");
    await user.click(screen.getByRole("button", { name: "Close filter editor" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("requires at least one operator and focuses the group on blocked submission", async () => {
    const user = userEvent.setup(),
      apply = vi.fn();
    render(<Harness initial={{ ...initial, operators: [] }} onApply={apply} />);
    await user.click(screen.getByRole("textbox", { name: "Filter label" }));
    await user.keyboard("{Enter}");
    await screen.findByText("Choose at least one operator.");
    expect(apply).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement?.getAttribute("type")).toBe("checkbox"));
  });
  it("disables Apply while validating or read-only but permits Cancel", async () => {
    const user = userEvent.setup(),
      cancel = vi.fn();
    const view = render(<Harness checking onCancel={cancel} />);
    expect(
      (screen.getByRole("button", { name: "Validating…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    view.rerender(<Harness disabled onCancel={cancel} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
});
