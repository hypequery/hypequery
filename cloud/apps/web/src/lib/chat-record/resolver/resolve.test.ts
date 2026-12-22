import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { buildResolverIndex, cachedResolverIndex } from "./index";
import { candidateIds, labelFor, resolveQuestion, type Candidate } from "./resolve";
import { stem } from "./text";

const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      description: "One row per order",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [
        {
          name: "country_region",
          type: "string",
          label: "Region",
          synonyms: ["area"],
          description: "Sales region of the buyer",
        },
        { name: "created_at", type: "timestamp", label: "Order date" },
      ],
      measures: [
        {
          name: "gross_revenue",
          aggregation: "sum",
          filters: [],
          label: "Gross revenue",
          synonyms: ["revenue", "sales"],
          description: "Order value before refunds",
        },
        {
          name: "net_revenue",
          aggregation: "sum",
          filters: [],
          label: "Net revenue",
          description: "Order value after refunds are taken off",
        },
        { name: "order_count", aggregation: "count", label: "Orders", filters: [] },
      ],
      filters: [{ name: "is_test", type: "boolean", label: "Test order" }],
      metrics: [],
      relationships: [],
    },
    {
      name: "subscriptions",
      source: "subscriptions",
      tenant: { kind: "not-required" },
      dimensions: [{ name: "plan", type: "string", label: "Plan" }],
      measures: [
        {
          name: "mrr",
          aggregation: "sum",
          label: "MRR",
          synonyms: ["recurring revenue"],
          filters: [],
        },
      ],
      filters: [],
      metrics: [],
      relationships: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

/** A profile whose "Revenue" has two meanings: ambiguous in the glossary. */
const profile = {
  glossary: [
    { term: "Revenue", meaning: "Money from orders, before refunds" },
    { term: "Revenue", meaning: "What finance books: orders net of refunds" },
    { term: "Churn", meaning: "Subscriptions cancelled in a period" },
  ],
  kpis: [{ name: "MRR", definition: "Monthly recurring revenue" }],
};

const index = buildResolverIndex({ contract, profile });
const phrase = (question: string, text: string) =>
  resolveQuestion(index, question).phrases.find((found) => found.text === text);

describe("the resolver's matchers", () => {
  it.each([
    // [question, phrase, top candidate, matchedBy]
    ["MRR by plan", "MRR", "field:subscriptions.mrr", "kpi"],
    ["sales by area", "sales", "field:orders.gross_revenue", "synonym"],
    ["sales by area", "area", "field:orders.country_region", "synonym"],
    ["net revenue last quarter", "net revenue", "field:orders.net_revenue", "label"],
    ["gross_revenue please", "gross_revenue", "field:orders.gross_revenue", "label"],
    ["how many orders", "orders", "field:orders.order_count", "label"],
    ["regions with the most nets", "regions", "field:orders.country_region", "normalised"],
    ["what about cancelled ones", "cancelled", "glossary:churn", "description"],
  ])("%s: %s → %s by %s", (question, text, target, matchedBy) => {
    const found = phrase(question, text);
    expect(found?.candidates[0]).toMatchObject({ id: target, matchedBy });
  });

  it("offers both readings when two descriptions match a word equally", () => {
    const refunds = phrase("what about refunds", "refunds")!;
    expect(refunds.label).toBe("Two readings");
    expect(refunds.candidates.map((candidate) => candidate.id).sort()).toEqual([
      "field:orders.gross_revenue",
      "field:orders.net_revenue",
    ]);
  });

  it("matches the longest phrase first", () => {
    const resolved = resolveQuestion(index, "recurring revenue by plan");
    expect(resolved.phrases.map((found) => found.text)).toEqual(["recurring revenue", "plan"]);
  });

  it("reports time words apart, never as fields", () => {
    const resolved = resolveQuestion(index, "Revenue by region last quarter, by month");
    expect(resolved.time.map((found) => [found.text, found.kind])).toEqual([
      ["last quarter", "range"],
      ["by month", "grain"],
    ]);
    expect(resolved.phrases.map((found) => found.text)).toEqual(["Revenue", "region"]);
  });

  it("marks an ambiguous glossary term as two readings, penalised", () => {
    const revenue = phrase("Revenue by region", "Revenue")!;
    expect(revenue.inGlossary).toBe(true);
    expect(revenue.label).toBe("Two readings");
    expect(revenue.candidates[0]).toMatchObject({
      id: "field:orders.gross_revenue",
      matchedBy: "term",
      glossary: { term: "Revenue", ambiguous: true },
    });
    expect(revenue.candidates[0]!.score).toBeLessThan(100);
  });

  it("names a glossary term that implements no field as the term itself", () => {
    const churn = phrase("churn by plan", "churn")!;
    expect(churn.candidates[0]).toMatchObject({ id: "glossary:churn", kind: "glossary" });
  });

  it("scales a measure's score by its ledger confidence", () => {
    const low = buildResolverIndex({
      contract,
      profile: {},
      ledger: [],
    });
    const found = resolveQuestion(low, "net revenue").phrases[0]!;
    // No ledger entries: whatever level the ledger gives, the score is strength × multiplier.
    expect(found.candidates[0]!.score).toBeLessThanOrEqual(92);
  });

  it("lists every offered candidate id, for checking interpretations", () => {
    const ids = candidateIds(resolveQuestion(index, "sales by area"));
    expect(ids.has("field:orders.gross_revenue")).toBe(true);
    expect(ids.has("field:orders.country_region")).toBe(true);
  });

  it("is deterministic", () => {
    expect(resolveQuestion(index, "Revenue by region last quarter")).toEqual(
      resolveQuestion(index, "Revenue by region last quarter"),
    );
  });
});

describe("settled readings (the matcher)", () => {
  const settled = [
    {
      id: "feedback-1",
      source: "correction" as const,
      question: "Revenue by region last quarter",
      phrase: "revenue",
      target: "field:orders.net_revenue",
      number: 12,
    },
  ];

  it("ranks a corrected reading first for a close question", () => {
    const corrected = buildResolverIndex({ contract, profile, settled });
    const revenue = resolveQuestion(corrected, "Revenue by region this quarter").phrases[0]!;
    expect(revenue.candidates[0]).toMatchObject({
      id: "field:orders.net_revenue",
      matchedBy: "verified",
      settled: { id: "feedback-1", number: 12 },
    });
  });

  it("ignores it for an unrelated question, and when the release dropped its field", () => {
    const corrected = buildResolverIndex({ contract, profile, settled });
    expect(
      resolveQuestion(corrected, "revenue of the new plan in Asia for enterprise customers")
        .phrases[0]!.candidates[0]!.matchedBy,
    ).not.toBe("verified");
    const stale = buildResolverIndex({
      contract,
      profile,
      settled: [{ ...settled[0]!, target: "field:orders.dropped_measure" }],
    });
    expect(stale.settled).toEqual([]);
  });
});

describe("labelFor", () => {
  const candidate = (overrides: Partial<Candidate>): Candidate => ({
    id: "field:orders.gross_revenue",
    kind: "field",
    label: "Gross revenue",
    matchedBy: "synonym",
    matched: "revenue",
    score: 94,
    ...overrides,
  });

  it.each([
    [candidate({ matchedBy: "term", score: 100 }), undefined, "Glossary term"],
    [candidate({ matchedBy: "kpi", score: 100 }), undefined, "Glossary term"],
    [candidate({}), undefined, "Synonym"],
    [candidate({ matchedBy: "label" }), undefined, "Synonym"],
    [candidate({ matchedBy: "normalised", score: 76 }), undefined, "Close match"],
    [candidate({ matchedBy: "description", score: 50 }), undefined, "Close match"],
    [candidate({}), candidate({ id: "field:orders.net_revenue", score: 88 }), "Two readings"],
    [candidate({}), candidate({ id: "field:orders.net_revenue", score: 60 }), "Synonym"],
    [candidate({ glossary: { term: "Revenue", ambiguous: true } }), undefined, "Two readings"],
    [candidate({ matchedBy: "verified" }), undefined, "Verified"],
    [undefined, undefined, "Assumed"],
  ] as const)("%# → %s", (top, runnerUp, label) => {
    expect(labelFor(top, runnerUp)).toBe(label);
  });
});

describe("the stemmer", () => {
  it.each([
    ["orders", "order"],
    ["refunded", "refund"],
    ["shipping", "ship"],
    ["categories", "category"],
    ["status", "status"],
    ["sales", "sale"],
    ["boxes", "box"],
  ])("%s → %s", (word, stemmed) => {
    expect(stem(word)).toBe(stemmed);
  });
});

describe("speed on a large release", () => {
  it("resolves under 50 ms once the index is cached", () => {
    const big = {
      ...contract,
      datasets: Array.from({ length: 60 }, (_, d) => ({
        ...(contract.datasets[0] as object),
        name: `dataset_${d}`,
        measures: Array.from({ length: 40 }, (_, m) => ({
          name: `measure_${d}_${m}`,
          aggregation: "sum",
          filters: [],
          label: `Measure ${m} of set ${d}`,
          synonyms: [`metric ${d} ${m}`],
          description: `How much of thing ${m} happened in area ${d} after refunds`,
        })),
      })),
    } as unknown as ProtocolDeploymentContract;
    const built = cachedResolverIndex("speed-test", () =>
      buildResolverIndex({ contract: big, profile }),
    );
    expect(cachedResolverIndex("speed-test", () => buildResolverIndex({ contract, profile }))).toBe(
      built,
    );
    const question = "Net revenue and refunds by region for enterprise customers last quarter";
    resolveQuestion(built, question);
    const times = Array.from({ length: 20 }, () => {
      const started = performance.now();
      resolveQuestion(built, question);
      return performance.now() - started;
    }).sort((a, b) => a - b);
    // The median, so a busy test machine (the whole suite in parallel) doesn't make it flaky.
    expect(times[10]!).toBeLessThan(50);
  });
});
