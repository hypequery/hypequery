// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditablePairs } from "./editable-pairs";

const rows = [
  { name: "MRR", detail: "Monthly recurring revenue" },
  { name: "ARR", detail: "Annual recurring revenue" },
];
const props = {
  noun: "term",
  namePlaceholder: "Term",
  detailPlaceholder: "Meaning",
  emptyText: "None",
};

describe("EditablePairs saving state", () => {
  afterEach(cleanup);
  it("fades a removed row with a spinner until its save lands, then drops it", async () => {
    const onCommit = vi.fn();
    const { rerender } = render(<EditablePairs {...props} rows={rows} onCommit={onCommit} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove term 1" }));
    expect(onCommit).toHaveBeenCalledWith([rows[1]]);
    expect(screen.getByLabelText("Removing")).toBeTruthy();
    rerender(<EditablePairs {...props} rows={rows} onCommit={onCommit} saving />);
    expect(screen.getByRole("button", { name: /Saving/ })).toHaveProperty("disabled", true);
    const saved = [rows[1]!];
    rerender(<EditablePairs {...props} rows={saved} onCommit={onCommit} />);
    expect(screen.queryByLabelText("Removing")).toBeNull();
    expect(screen.queryByText("MRR")).toBeNull();
    expect(screen.getByRole("button", { name: /Add term/ })).toHaveProperty("disabled", false);
  });

  it("brings the row back when the save ends without dropping it (a failed save)", async () => {
    const onCommit = vi.fn();
    const { rerender } = render(<EditablePairs {...props} rows={rows} onCommit={onCommit} />);
    await userEvent.click(screen.getByRole("button", { name: "Remove term 1" }));
    rerender(<EditablePairs {...props} rows={rows} onCommit={onCommit} saving />);
    rerender(<EditablePairs {...props} rows={rows} onCommit={onCommit} />);
    expect(screen.queryByLabelText("Removing")).toBeNull();
    expect(screen.getByText("MRR")).toBeTruthy();
  });
});
