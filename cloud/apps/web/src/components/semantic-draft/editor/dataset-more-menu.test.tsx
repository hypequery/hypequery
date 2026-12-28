// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DatasetMoreMenu } from "./dataset-more-menu";
import type { FieldSuggestion } from "@/lib/semantic-draft/contract/field-suggestions";

const suggestion: FieldSuggestion = {
  id: "dimension:state",
  kind: "dimension",
  column: "state",
  reason: "Categorical column · dimension",
  edit: {
    name: "state",
    field: "state",
    type: "string",
    label: "State",
    description: "",
    filterable: true,
    groupable: true,
  },
};
afterEach(cleanup);

const openMenu = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Dataset actions" }));

describe("the dataset's ⋯ menu", () => {
  it("opens suggestions in a modal, applying one only when Add is clicked", async () => {
    const user = userEvent.setup();
    const accept = vi.fn();
    render(<DatasetMoreMenu kind="dimension" suggestions={[suggestion]} onAccept={accept} />);
    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Suggested dimensions (1)" }));
    expect(screen.getByRole("dialog", { name: "Suggested dimensions" })).toBeTruthy();
    expect(screen.getByText("state · string ← state")).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Add suggested dimension state" }));
    expect(accept).toHaveBeenCalledExactlyOnceWith(suggestion);
  });

  it("blocks accepting while the draft is busy", async () => {
    const user = userEvent.setup();
    render(
      <DatasetMoreMenu
        kind="dimension"
        suggestions={[suggestion]}
        suggestionsDisabled
        onAccept={vi.fn()}
      />,
    );
    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Suggested dimensions (1)" }));
    expect(
      (screen.getByRole("button", { name: "Add suggested dimension state" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("confirms Remove dataset before removing", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn(async () => true);
    render(<DatasetMoreMenu removal={{ name: "orders", disabled: false, onRemove }} />);
    await openMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Remove dataset" }));
    expect(onRemove).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Remove orders?" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove dataset" }));
    expect(onRemove).toHaveBeenCalledOnce();
  });

  it("shows nothing with no suggestions for the tab and nothing to remove", () => {
    render(<DatasetMoreMenu kind="measure" suggestions={[suggestion]} onAccept={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Dataset actions" })).toBeNull();
  });
});
