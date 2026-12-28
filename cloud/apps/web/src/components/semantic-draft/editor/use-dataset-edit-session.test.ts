import { describe, expect, it } from "vitest";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { rebaseSession, sessionFor } from "./use-dataset-edit-session";

const dataset = (label: string) => ({
  name: "orders",
  source: "orders",
  tenant: { kind: "not-required" },
  dimensions: [],
  filters: [],
  relationships: [],
  measures: [
    {
      name: "revenue",
      aggregation: "sum",
      field: "amount",
      filters: [],
      label,
    },
  ],
});
const stateAt = (revision: number, label: string) =>
  ({ revision, draft: { datasets: [dataset(label)] } }) as unknown as DraftState;

describe("rebaseSession", () => {
  it("is clean when nothing changed while the save ran", () => {
    const base = sessionFor(stateAt(1, "Revenue"), "orders");
    const saved = { ...base, edits: [{ ...base.edits[0]!, label: "Rev" }] };
    const result = rebaseSession(saved, saved, stateAt(2, "Rev"));
    expect(result.baseline.revision).toBe(2);
    expect(result.edits[0]!.label).toBe("Rev");
    expect(result.baseline.edits).toEqual(result.edits);
  });

  it("keeps text typed while the save ran, and only moves the baseline", () => {
    const base = sessionFor(stateAt(1, "Revenue"), "orders");
    const saved = { ...base, edits: [{ ...base.edits[0]!, label: "Rev" }] };
    // The member kept typing after the snapshot was sent.
    const current = { ...base, edits: [{ ...base.edits[0]!, label: "Revenue by day" }] };
    const result = rebaseSession(current, saved, stateAt(2, "Rev"));
    expect(result.edits[0]!.label).toBe("Revenue by day");
    expect(result.baseline.revision).toBe(2);
    expect(result.baseline.edits[0]!.label).toBe("Rev");
  });

  it("keeps a row editor opened during the save", () => {
    const base = sessionFor(stateAt(1, "Revenue"), "orders");
    const current = { ...base, editor: { index: 0, value: { ...base.edits[0]!, label: "x" } } };
    const result = rebaseSession(current, base, stateAt(2, "Revenue"));
    expect(result.editor?.value.label).toBe("x");
    expect(result.baseline.revision).toBe(2);
  });
});
