// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MeasureRowForm } from "./measure-row-form";
import type { MeasureEdit } from "@/lib/semantic-draft/contract/measure-input";
import type { FormulaNode } from "@/lib/semantic-draft/contract/formula-builder";

const original: MeasureEdit = {
  originalName: "revenue",
  name: "revenue",
  type: "sum",
  field: "amount",
  formula: "",
  label: "Revenue",
  description: "Sales",
  format: "currency",
  currency: "EUR",
};
const base = {
  initial: original,
  adding: false,
  measures: [{ name: "order_count", label: "Orders" }],
  columnNames: ["amount", "id"],
  disabled: false,
  checking: false,
  valid: true,
  datasetIndex: 0,
  rowIndex: 0,
  expression: null,
  onChange: () => {},
  onApply: () => {},
  onCancel: () => {},
};
function Harness(props: Partial<React.ComponentProps<typeof MeasureRowForm>>) {
  const [value, setValue] = useState(props.initial ?? original);
  const [expression, setExpression] = useState<FormulaNode | null>(props.expression ?? null);
  return (
    <MeasureRowForm
      {...base}
      {...props}
      initial={value}
      expression={expression}
      onChange={(patch, node) => {
        setValue((current) => ({ ...current, ...patch }));
        if (node) setExpression(node);
        props.onChange?.(patch, node);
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
// Without a delay, user-event skips its per-keystroke and per-pointer-action `setTimeout(0)`.
// Those real-timer waits stretch under parallel suite load and push these tests past the timeout.
const setupUser = () => userEvent.setup({ delay: null });
const select = async (user: ReturnType<typeof setupUser>, label: string, option: string) => {
  await user.click(screen.getByRole("combobox", { name: label }));
  await user.click(await screen.findByRole("option", { name: option }));
};

// Each case chains many user-event steps through Radix Select. Under full-suite load the 5s default
// can expire, and a timed-out case keeps acting on the next case's DOM, so allow more time.
describe("measure row form interactions", { timeout: 20_000 }, () => {
  it("submits the mirrored values once with Enter and rejects an empty name", async () => {
    const user = setupUser();
    const apply = vi.fn();
    const changed = vi.fn();
    render(<Harness onApply={apply} onChange={changed} />);
    const name = screen.getByRole("textbox", { name: "Measure name" });
    await user.clear(name);
    await user.keyboard("{Enter}");
    expect(apply).not.toHaveBeenCalled();
    expect(await screen.findByText("Enter a measure name.")).toBeTruthy();
    expect(document.activeElement).toBe(name);
    await user.type(name, "sales");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(changed).toHaveBeenLastCalledWith({ name: "sales" }, undefined);
  });
  it.each(["window", "shift", "nested", "total"] as const)(
    "saves a new label for a %s, which has no column to choose",
    async (type) => {
      const user = setupUser();
      const apply = vi.fn();
      render(<Harness initial={{ ...original, type, field: "" }} onApply={apply} />);
      expect(screen.queryByRole("combobox", { name: "Measure column" })).toBeNull();
      await user.type(screen.getByRole("textbox", { name: "Measure label" }), " to date{Enter}");
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    },
  );
  it("blocks pending validation and read-only submission while keeping Cancel and Close available", async () => {
    const user = setupUser();
    const apply = vi.fn(),
      cancel = vi.fn();
    const view = render(<Harness checking valid={false} onApply={apply} onCancel={cancel} />);
    const button = screen.getByRole("button", {
      name: "Checking…",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await user.click(screen.getByRole("textbox", { name: "Measure name" }));
    await user.keyboard("{Enter}");
    expect(apply).not.toHaveBeenCalled();
    view.rerender(<Harness disabled valid={false} onApply={apply} onCancel={cancel} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Close measure editor" }));
    expect(cancel).toHaveBeenCalledTimes(2);
  });
  it("associates server errors with fields, focuses them on submit and clears them without resetting typed values", async () => {
    const user = setupUser();
    const issues = [
      {
        path: "$.datasets[0].measures[0].name",
        message: "A measure with this name already exists.",
      },
    ];
    const view = render(<Harness valid={false} issues={issues} />);
    const input = screen.getByRole("textbox", { name: "Measure name" });
    await screen.findByText(issues[0]!.message);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const message = screen.getByText(issues[0]!.message);
    expect(input.getAttribute("aria-describedby")).toContain(message.id);
    const label = screen.getByRole("textbox", { name: "Measure label" });
    await user.clear(label);
    await user.type(label, "My recovered label");
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(input);
    view.rerender(<Harness checking valid={false} issues={[]} />);
    await waitFor(() => expect(screen.queryByText(issues[0]!.message)).toBeNull());
    expect((label as HTMLInputElement).value).toBe("My recovered label");
    view.rerender(<Harness valid />);
    await waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("false"));
    expect((label as HTMLInputElement).value).toBe("My recovered label");
  });
  it("validates percentile levels and removes hidden-field blockers when the type changes", async () => {
    const user = setupUser(),
      apply = vi.fn();
    render(<Harness onApply={apply} />);
    await select(user, "Measure type", "Percentile");
    const level = screen.getByRole("textbox", { name: "Percentile level" });
    await user.type(level, "1.2");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(apply).not.toHaveBeenCalled();
    await screen.findByText("Choose a percentile level from 0 to 1 (0.5 is the median).");
    await select(user, "Measure type", "Sum");
    expect(screen.queryByRole("textbox", { name: "Percentile level" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  });
  it("selects a type with the keyboard without submitting the form", async () => {
    const user = setupUser(),
      apply = vi.fn(),
      changed = vi.fn();
    render(<Harness onApply={apply} onChange={changed} />);
    await user.click(screen.getByRole("combobox", { name: "Measure type" }));
    await screen.findByRole("listbox");
    // Separate presses let React commit the highlighted option before Enter selects it.
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");
    expect(apply).not.toHaveBeenCalled();
    expect(changed.mock.lastCall?.[0]).toHaveProperty("type");
    expect(screen.getByRole("form", { name: "Edit revenue" })).toBeTruthy();
  });
  it("requires the argMax selection column and keeps source and selection fields separate", async () => {
    const user = setupUser(),
      apply = vi.fn(),
      changed = vi.fn();
    render(<Harness onApply={apply} onChange={changed} />);
    await select(user, "Measure type", "Value at maximum (argMax)");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(apply).not.toHaveBeenCalled();
    await screen.findByText("Choose a selection column.");
    await select(user, "Selection column", "id");
    expect(changed).toHaveBeenLastCalledWith({ argField: "id" }, undefined);
    expect(screen.getByRole("combobox", { name: "Measure column" }).textContent).toContain(
      "amount",
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  });
  it("keeps currency on hide/show and normalizes new currency input", async () => {
    const user = setupUser(),
      changed = vi.fn();
    render(<Harness onChange={changed} />);
    await select(user, "Measure format", "Default");
    expect(screen.queryByRole("textbox", { name: "Measure currency" })).toBeNull();
    await select(user, "Measure format", "currency");
    const currency = screen.getByRole("textbox", { name: "Measure currency" }) as HTMLInputElement;
    expect(currency.value).toBe("EUR");
    await user.clear(currency);
    await user.type(currency, "usd");
    expect(currency.value).toBe("USD");
    expect(changed).toHaveBeenLastCalledWith({ currency: "USD" }, undefined);
  });
  it("updates the derived expression through the form and surfaces Core formula errors", async () => {
    const user = setupUser(),
      changed = vi.fn();
    const view = render(<Harness onChange={changed} />);
    await select(user, "Measure type", "Derived");
    expect(screen.getByLabelText("Generated expression").textContent).toContain("order_count");
    await select(user, "Calculation operation", "Divide (÷)");
    expect(screen.getByLabelText("Generated expression").textContent).toContain("nullIfZero");
    expect(changed.mock.lastCall?.[0].formula).toContain("nullIfZero");
    view.rerender(
      <Harness
        onChange={changed}
        valid={false}
        issues={[
          { path: "$.datasets[0].measures[0].uses[0].measure", message: "Unknown measure." },
        ]}
      />,
    );
    const error = await screen.findByText("Unknown measure.");
    const operation = screen.getByRole("combobox", { name: "Calculation operation" });
    expect(operation.getAttribute("aria-describedby")).toContain(error.id);
    await user.click(screen.getByRole("textbox", { name: "Measure label" }));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(operation);
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
  it("loads recovered values on a fresh mount and cancels without applying", async () => {
    const user = setupUser(),
      apply = vi.fn(),
      cancel = vi.fn();
    render(
      <Harness
        initial={{ ...original, name: "recovered", label: "Unfinished work" }}
        onApply={apply}
        onCancel={cancel}
      />,
    );
    expect((screen.getByRole("textbox", { name: "Measure name" }) as HTMLInputElement).value).toBe(
      "recovered",
    );
    expect((screen.getByRole("textbox", { name: "Measure label" }) as HTMLInputElement).value).toBe(
      "Unfinished work",
    );
    await user.clear(screen.getByRole("textbox", { name: "Measure name" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
  });
});
