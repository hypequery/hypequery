// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DimensionEditingTable } from "./dimension-editing-table";
import type { DimensionEdit } from "@/lib/semantic-draft/contract/dimension-input";

/** Opens a row's options menu (row actions live there) and returns the named item. */
async function rowAction(user: { click: (element: Element) => Promise<void> }, name: string) {
  const target = name.replace(/^(Edit|Delete) /, "");
  await user.click(screen.getByRole("button", { name: `Options for ${target}` }));
  return screen.findByRole("menuitem", { name });
}

const edit: DimensionEdit = {
  originalName: "status",
  name: "status",
  type: "string",
  field: "state",
  label: "Status",
  description: "",
  filterable: true,
  groupable: true,
};
const props = {
  edits: [edit],
  baseline: [edit],
  editor: null,
  sourceColumns: [{ name: "state", type: "String" }],
  disabled: false,
  checking: false,
  valid: true,
  datasetIndex: 0,
  readOnlyNames: [],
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
afterEach(cleanup);
describe("dimension table actions", () => {
  it("keeps action buttons mounted across validation updates", () => {
    const view = render(<DimensionEditingTable {...props} />);
    const options = screen.getByRole("button", { name: "Options for dimension status" });
    view.rerender(<DimensionEditingTable {...props} checking />);
    expect(screen.getByRole("button", { name: "Options for dimension status" })).toBe(options);
  });
  it("requires explicit delete confirmation and focuses Cancel", async () => {
    const user = userEvent.setup(),
      remove = vi.fn();
    render(<DimensionEditingTable {...props} onRemove={remove} />);
    await user.click(await rowAction(user, "Delete dimension status"));
    expect(document.activeElement).toBe(await screen.findByRole("button", { name: "Cancel" }));
    expect(remove).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete dimension" }));
    expect(remove).toHaveBeenCalledExactlyOnceWith(0);
  });
  it("invalidates a delete confirmation after the row or read-only state changes", async () => {
    const user = userEvent.setup(),
      remove = vi.fn();
    const view = render(<DimensionEditingTable {...props} onRemove={remove} />);
    await user.click(await rowAction(user, "Delete dimension status"));
    view.rerender(
      <DimensionEditingTable
        {...props}
        edits={[{ ...edit, label: "New status" }]}
        onRemove={remove}
      />,
    );
    const confirm = await screen.findByRole("button", { name: "Delete dimension" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(confirm);
    expect(remove).not.toHaveBeenCalled();
  });
  it("locks unsupported SQL dimensions and filters ordinary rows", async () => {
    const user = userEvent.setup();
    render(<DimensionEditingTable {...props} readOnlyNames={["status"]} />);
    expect(screen.getByText("SQL (read-only)")).toBeTruthy();
    expect(((await rowAction(user, "Edit dimension status")) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.type(screen.getByRole("textbox", { name: "Filter dimensions" }), "missing");
    expect(screen.getByText("No matching dimensions.")).toBeTruthy();
  });
});
