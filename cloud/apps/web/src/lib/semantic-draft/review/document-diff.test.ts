import { describe, expect, it } from "vitest";
import type { BusinessProfile } from "../draft/business-profile";
import { diffBusinessProfiles } from "./document-diff";

const live: BusinessProfile = {
  summary: "A subscription box for coffee.",
  kpis: [
    { name: "MRR", definition: "Monthly recurring revenue." },
    { name: "Churn", definition: "Subscribers lost per month." },
  ],
  glossary: [{ term: "Box", meaning: "One monthly shipment." }],
};

describe("diffBusinessProfiles", () => {
  it("shows everything as added on a first publish", () => {
    const diff = diffBusinessProfiles({}, live);
    expect(diff.summary).toEqual({ added: 4, modified: 0, removed: 0 });
    expect(diff.changes.map((change) => [change.document, change.item, change.name])).toEqual([
      ["business", "context", "Summary"],
      ["business", "kpi", "Churn"],
      ["business", "kpi", "MRR"],
      ["glossary", "term", "Box"],
    ]);
    expect(diff.changes.every((change) => change.before === undefined)).toBe(true);
  });

  it("finds an added glossary term", () => {
    const diff = diffBusinessProfiles(live, {
      ...live,
      glossary: [...live.glossary!, { term: "Roaster", meaning: "A coffee supplier." }],
    });
    expect(diff.changes).toEqual([
      {
        document: "glossary",
        item: "term",
        name: "Roaster",
        change: "added",
        after: "A coffee supplier.",
      },
    ]);
  });

  it("finds a changed definition", () => {
    const diff = diffBusinessProfiles(live, {
      ...live,
      kpis: [{ name: "MRR", definition: "Recurring revenue, monthly." }, live.kpis![1]!],
    });
    expect(diff.changes).toEqual([
      {
        document: "business",
        item: "kpi",
        name: "MRR",
        change: "modified",
        before: "Monthly recurring revenue.",
        after: "Recurring revenue, monthly.",
      },
    ]);
    expect(diff.summary).toEqual({ added: 0, modified: 1, removed: 0 });
  });

  it("finds a removed KPI", () => {
    const diff = diffBusinessProfiles(live, { ...live, kpis: [live.kpis![0]!] });
    expect(diff.changes).toEqual([
      {
        document: "business",
        item: "kpi",
        name: "Churn",
        change: "removed",
        before: "Subscribers lost per month.",
      },
    ]);
  });

  it("finds nothing when only whitespace differs", () => {
    const diff = diffBusinessProfiles(live, {
      summary: "  A subscription box for coffee. ",
      kpis: live.kpis!.map((kpi) => ({ ...kpi, name: ` ${kpi.name} ` })),
      glossary: [{ term: " Box ", meaning: "One monthly shipment. " }],
      goals: [" "],
    });
    expect(diff.changes).toEqual([]);
    expect(diffBusinessProfiles(live, live)).toEqual({
      changes: [],
      summary: { added: 0, modified: 0, removed: 0 },
    });
  });

  it("reports a reorder, which changes what publishes, without sorting it away", () => {
    const diff = diffBusinessProfiles(live, { ...live, kpis: [...live.kpis!].reverse() });
    expect(diff.changes).toEqual([
      {
        document: "business",
        item: "kpi",
        name: "KPI order",
        change: "modified",
        reordered: true,
        before: "MRR\nChurn",
        after: "Churn\nMRR",
      },
    ]);
    expect(diff.summary).toEqual({ added: 0, modified: 1, removed: 0 });
  });

  it("doesn't call an addition or removal a reorder", () => {
    const diff = diffBusinessProfiles(live, {
      ...live,
      kpis: [{ name: "ARPU", definition: "Revenue per user." }, ...live.kpis!.slice(1)],
    });
    expect(diff.changes.map((change) => [change.name, change.change])).toEqual([
      ["ARPU", "added"],
      ["MRR", "removed"],
    ]);
  });
});
