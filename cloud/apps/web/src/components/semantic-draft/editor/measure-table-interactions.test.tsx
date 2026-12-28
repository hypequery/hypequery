// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MeasureEditingTable } from "./measure-editing-table";
import type { MeasureEdit } from "@/lib/semantic-draft/contract/measure-input";

/** Opens a row's options menu (row actions live there) and returns the named item. */
async function rowAction(user: { click: (element: Element) => Promise<void> }, name: string) {
  const target = name.replace(/^(Edit|Delete) /, "");
  await user.click(screen.getByRole("button", { name: `Options for ${target}` }));
  return screen.findByRole("menuitem", { name });
}

const original: MeasureEdit = {
  name: "sales",
  type: "sum",
  field: "amount",
  label: "Sales",
  description: "",
  formula: "",
  format: "",
  currency: "",
};
const props = {
  datasetIndex: 0,
  edits: [original],
  baseline: [original],
  editor: null,
  columnNames: ["amount"],
  disabled: false,
  checking: false,
  valid: true,
  onEdit: () => {},
  onChange: () => {},
  onApply: () => {},
  onCancel: () => {},
  onAdd: () => {},
  onRemove: () => {},
};
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("measure delete confirmation", () => {
  it("focuses Cancel and only removes a row after explicit confirmation", async () => {
    const user = userEvent.setup(),
      remove = vi.fn();
    render(<MeasureEditingTable {...props} onRemove={remove} />);
    await user.click(await rowAction(user, "Delete sales"));
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    await user.click(cancel);
    expect(remove).not.toHaveBeenCalled();
    await user.click(await rowAction(user, "Delete sales"));
    await user.click(await screen.findByRole("button", { name: "Delete measure" }));
    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
    expect(document.querySelector(".animate-table-row-out")).toBeNull();
  });
  it("blocks confirmation if the row or writable state changes while the dialog is open", async () => {
    const user = userEvent.setup(),
      remove = vi.fn();
    const view = render(<MeasureEditingTable {...props} onRemove={remove} />);
    await user.click(await rowAction(user, "Delete sales"));
    await screen.findByRole("dialog");
    view.rerender(
      <MeasureEditingTable
        {...props}
        edits={[{ ...original, label: "Changed elsewhere" }]}
        onRemove={remove}
      />,
    );
    const confirm = screen.getByRole("button", {
      name: "Delete measure",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
  });
});

const other = { ...original, name: "orders", label: "Orders" };
it("retains only the successfully deleted row during its exit and preserves following row identity", () => {
  vi.useFakeTimers();
  const view = render(<MeasureEditingTable {...props} edits={[original, other]} />);
  const following = document.querySelector('[data-row-id="orders"]');
  view.rerender(<MeasureEditingTable {...props} edits={[other]} />);
  const removed = document.querySelector('[data-row-id="sales"]');
  expect(removed?.classList.contains("animate-table-row-out")).toBe(true);
  expect(removed?.getAttribute("aria-hidden")).toBe("true");
  expect(document.querySelector('[data-row-id="orders"]')).toBe(following);
  act(() => vi.advanceTimersByTime(180));
  expect(document.querySelector('[data-row-id="sales"]')).toBeNull();
  expect(document.querySelector('[data-row-id="orders"]')).toBe(following);
});
it("skips the exit delay for reduced motion and clears retained rows when switching datasets", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const view = render(<MeasureEditingTable {...props} />);
  view.rerender(<MeasureEditingTable {...props} edits={[]} />);
  act(() => vi.advanceTimersByTime(0));
  expect(document.querySelector('[data-row-id="sales"]')).toBeNull();
  view.rerender(<MeasureEditingTable {...props} />);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  view.rerender(<MeasureEditingTable {...props} edits={[]} />);
  expect(document.querySelector(".animate-table-row-out")).toBeTruthy();
  view.rerender(<MeasureEditingTable {...props} datasetIndex={1} edits={[other]} />);
  expect(document.querySelector('[data-row-id="sales"]')).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("sorts measures without changing which draft index edit and delete target", async () => {
  const user = userEvent.setup(),
    edit = vi.fn(),
    remove = vi.fn();
  render(
    <MeasureEditingTable {...props} edits={[original, other]} onEdit={edit} onRemove={remove} />,
  );
  const order = () =>
    Array.from(document.querySelectorAll("[data-row-id]")).map((row) =>
      row.getAttribute("data-row-id"),
    );
  expect(order()).toEqual(["sales", "orders"]);
  const sort = screen.getByRole("button", { name: "Sort by Name" });
  await user.click(sort);
  expect(order()).toEqual(["orders", "sales"]);
  expect(sort.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  await user.click(await rowAction(user, "Edit orders"));
  expect(edit).toHaveBeenCalledExactlyOnceWith(1);
  await user.click(await rowAction(user, "Delete orders"));
  await user.click(await screen.findByRole("button", { name: "Delete measure" }));
  expect(remove).toHaveBeenCalledExactlyOnceWith(1);
  await user.click(sort);
  expect(order()).toEqual(["sales", "orders"]);
  expect(sort.closest("th")?.getAttribute("aria-sort")).toBe("descending");
});

it("keeps a new measure input mounted and focused as its name changes", async () => {
  const initial = { ...original, name: "measure_2" };
  function AddingMeasure() {
    const [value, setValue] = useState(initial);
    return (
      <MeasureEditingTable
        {...props}
        editor={{ index: 1, value }}
        onChange={(patch) => setValue((current) => ({ ...current, ...patch }))}
      />
    );
  }
  const user = userEvent.setup();
  render(<AddingMeasure />);
  const name = screen.getByRole("textbox", { name: "Measure name" });
  const blur = vi.fn();
  name.addEventListener("blur", blur);
  await user.click(name);
  await user.type(name, "_net");
  expect(screen.getByRole("textbox", { name: "Measure name" })).toBe(name);
  expect(document.activeElement).toBe(name);
  expect((name as HTMLInputElement).value).toBe("measure_2_net");
  expect(blur).not.toHaveBeenCalled();
});
