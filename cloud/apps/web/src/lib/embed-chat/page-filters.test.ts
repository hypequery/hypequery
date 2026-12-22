import { describe, expect, it } from "vitest";
import { pageFilterContext } from "./page-filters";

const filter = (name: string, operator: "eq" | "in", value: unknown) =>
  ({
    kind: "comparison",
    operator,
    left: { kind: "reference", name },
    right: { kind: "literal", value },
  }) as never;

const catalog = {
  datasets: [
    { name: "shipments", filters: [{ name: "region", operators: ["eq", "in"] }] },
    { name: "invoices", filters: [{ name: "plan", operators: ["eq"] }] },
  ],
} as never;

describe("page filters", () => {
  it("narrows only the datasets that declare a filter, once", () => {
    const context = pageFilterContext([filter("region", "eq", "EMEA")], catalog);
    if (!context.ok) throw new Error("refused");
    const narrowed = context.narrow("shipments", { measures: ["shipments"] });
    expect(narrowed.filters).toEqual([filter("region", "eq", "EMEA")]);
    expect(context.narrow("shipments", narrowed).filters).toHaveLength(1);
    expect(context.narrow("invoices", { measures: ["total"] })).toEqual({ measures: ["total"] });
    expect(context.note).toContain('"region"');
  });

  it("refuses filters the catalog doesn't declare, or with an operator it doesn't allow", () => {
    expect(pageFilterContext([filter("cost_center", "eq", "x")], catalog)).toEqual({
      ok: false,
      unknown: ["cost_center"],
    });
    expect(pageFilterContext([filter("plan", "in", ["pro"])], catalog).ok).toBe(false);
  });
});
