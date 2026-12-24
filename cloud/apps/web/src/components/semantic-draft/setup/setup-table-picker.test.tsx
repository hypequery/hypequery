// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SetupTablePicker } from "./setup-table-picker";

afterEach(cleanup);
const tables = [
  { name: "events", database: "default", note: "", columns: 4, central: true },
  {
    name: "daily_active_users",
    database: "default",
    note: "",
    columns: 2,
    central: false,
    blocked: "stores pre-calculated results that I can't combine yet",
  },
];

describe("setup table picker", () => {
  it("says which tables can't be modelled yet and never picks or counts them", () => {
    const onChange = vi.fn();
    render(
      <SetupTablePicker
        tables={tables}
        chosen={["events", "daily_active_users"]}
        onChange={onChange}
        onAnalyse={() => {}}
        busy={false}
      />,
    );
    expect(
      screen.getByText(
        "Can't model yet: it stores pre-calculated results that I can't combine yet.",
      ),
    ).toBeTruthy();
    const [events, blocked] = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(blocked!.disabled).toBe(true);
    expect(blocked!.checked).toBe(false);
    expect(screen.getByRole("button", { name: "Analyse 1 table" })).toBeTruthy();
    fireEvent.click(events!);
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it("hides the storage engine for uploaded files, not for a customer's ClickHouse", () => {
    const row = { note: "", columns: 4, central: true, rows: 12, bytes: 2048, engine: "MergeTree" };
    const { rerender } = render(
      <SetupTablePicker
        tables={[{ ...row, name: "orders", database: "up_a6bf706ecb1e4711b9ed1b66d41325a7" }]}
        chosen={["orders"]}
        onChange={() => {}}
        onAnalyse={() => {}}
        busy={false}
      />,
    );
    expect(screen.getByText(/12 rows/).textContent).not.toContain("MergeTree");
    rerender(
      <SetupTablePicker
        tables={[{ ...row, name: "orders", database: "analytics" }]}
        chosen={["orders"]}
        onChange={() => {}}
        onAnalyse={() => {}}
        busy={false}
      />,
    );
    expect(screen.getByText(/12 rows/).textContent).toContain("MergeTree");
  });

  it("groups tables by database when the connection has several, each by its own name", () => {
    render(
      <SetupTablePicker
        tables={[
          { name: "responses", database: "hq_feedback", note: "", columns: 6, central: true },
          { name: "hq_retail.orders", database: "hq_retail", note: "", columns: 8, central: true },
          { name: "hq_retail.stores", database: "hq_retail", note: "", columns: 3, central: false },
        ]}
        chosen={["responses", "hq_retail.orders"]}
        onChange={() => {}}
        onAnalyse={() => {}}
        busy={false}
      />,
    );
    const retail = screen.getByRole("group", { name: "Database hq_retail" });
    expect(retail.textContent).toContain("2 tables");
    expect(retail.textContent).toContain("orders");
    expect(retail.textContent).not.toContain("hq_retail.orders");
    expect(screen.getByRole("group", { name: "Database hq_feedback" }).textContent).toContain(
      "responses",
    );
    expect(screen.getByRole("button", { name: "Analyse 2 tables" })).toBeTruthy();
  });
});
