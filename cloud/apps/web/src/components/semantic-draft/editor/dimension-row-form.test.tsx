// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DimensionRowForm } from "./dimension-row-form";
import type { DimensionEdit } from "@/lib/semantic-draft/contract/dimension-input";
const original: DimensionEdit = {
  originalName: "status",
  name: "status",
  type: "string",
  field: "state",
  label: "Status",
  description: "Orders",
  filterable: true,
  groupable: false,
};
const defaults = {
  initial: original,
  adding: false,
  columns: [
    { name: "state", type: "String" },
    { name: "created_at", type: "DateTime" },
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
function Harness(props: Partial<React.ComponentProps<typeof DimensionRowForm>>) {
  const [value, setValue] = useState(props.initial ?? original);
  return (
    <DimensionRowForm
      {...defaults}
      {...props}
      initial={value}
      onChange={(patch) => {
        setValue((current) => ({ ...current, ...patch }));
        props.onChange?.(patch);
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
const select = async (user: ReturnType<typeof userEvent.setup>, label: string, option: string) => {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
};
describe("dimension form interactions", () => {
  it("mirrors text without resetting it and submits a valid row with Enter", async () => {
    const user = userEvent.setup(),
      apply = vi.fn(),
      change = vi.fn();
    render(<Harness onApply={apply} onChange={change} />);
    await user.clear(screen.getByRole("textbox", { name: "Dimension name" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension name" }), "order_status");
    await user.keyboard("{Enter}");
    expect(apply).toHaveBeenCalledOnce();
    expect(change).toHaveBeenLastCalledWith({ name: "order_status" });
  });
  it("associates errors with their control, focuses blocked submit and keeps Cancel available", async () => {
    const user = userEvent.setup(),
      cancel = vi.fn(),
      apply = vi.fn();
    render(
      <Harness
        valid={false}
        issues={[{ path: "$.datasets[0].dimensions[0].name", message: "Already exists." }]}
        onCancel={cancel}
        onApply={apply}
      />,
    );
    const input = screen.getByRole("textbox", { name: "Dimension name" });
    await screen.findByText("Already exists.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await user.click(input);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(input);
    expect(apply).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("maps column failures to the source select without replacing recovered text", async () => {
    render(
      <Harness
        initial={{ ...original, label: "Recovered status" }}
        issues={[
          { path: "$.datasets[0].dimensions[0].source.column", message: "Missing source column." },
        ]}
        valid={false}
      />,
    );
    await screen.findByText("Missing source column.");
    expect(
      (screen.getByRole("textbox", { name: "Dimension label" }) as HTMLInputElement).value,
    ).toBe("Recovered status");
    expect(
      screen.getByRole("combobox", { name: "Dimension column" }).getAttribute("aria-invalid"),
    ).toBe("true");
  });
  it("infers the protocol type from the selected source column", async () => {
    const user = userEvent.setup(),
      change = vi.fn();
    render(<Harness onChange={change} />);
    await select(user, "Dimension column", "created_at · DateTime");
    expect(change).toHaveBeenLastCalledWith({ field: "created_at", type: "timestamp" });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Dimension type" }).textContent).toContain(
        "timestamp",
      ),
    );
  });
  it("keeps boolean select values visible and emits real booleans", async () => {
    const user = userEvent.setup(),
      change = vi.fn();
    render(<Harness onChange={change} />);
    expect(screen.getByRole("combobox", { name: "Dimension groupable" }).textContent).toContain(
      "No",
    );
    await select(user, "Dimension groupable", "Yes");
    expect(change).toHaveBeenLastCalledWith({ groupable: true });
  });
  it("blocks Apply while checking or disabled and always permits Close", async () => {
    const user = userEvent.setup(),
      cancel = vi.fn();
    const view = render(<Harness checking onCancel={cancel} />);
    expect(
      (screen.getByRole("button", { name: "Validating…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    view.rerender(<Harness disabled onCancel={cancel} />);
    await user.click(screen.getByRole("button", { name: "Close dimension editor" }));
    expect(cancel).toHaveBeenCalledOnce();
  });
});
