import { describe, expect, it } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import { publicationEligibility } from "@/lib/semantic-draft/eligibility/publication-eligibility";
import { measureConfirmationFingerprint } from "@/lib/semantic-draft/checks/measure-confirmations";
import { ledgerContext, type OnboardingEntry } from "../ledger/ledger";
import {
  documentDecisionEntry,
  documentSourceFingerprint,
  makeDocumentProposal,
  resolveDocumentProposal,
  scopedDefinitions,
  type DocumentEdit,
} from "./document-decisions";
import { upgradeContract2To3 } from "@/lib/contracts/authored";
const at = "2026-10-24T10:00:00.000Z";
const later = "2026-10-24T10:01:00.000Z";
const fact: OnboardingEntry = {
  id: "a".repeat(64),
  logicalKey: "measure:orders.revenue:M1",
  kind: "fact",
  claim: "Measured revenue is 12",
  evidence: "Measured comparison",
  proof: {
    sql: "SELECT sensitive_value FROM orders",
    result: { value: "private-proof-sample" },
    at,
  },
  confidence: "high",
  impact: "No delta",
  appliesTo: { tables: ["orders"], measures: ["orders.revenue"] },
  status: "active",
  fingerprint: "fact-fingerprint",
  recordedAt: at,
};
const edit: DocumentEdit = {
  document: "model",
  section: "Revenue definition",
  change: "override",
  text: "Count distinct invoice amounts instead of summing them.",
  scope: { tables: [], measures: ["orders.revenue"] },
};
export function documentDraft(aggregation: "sum" | "countDistinct" = "sum"): SemanticDraft {
  const contract = prepareProtocolDeploymentContract({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        description: "Orders",
        source: "orders",
        tenant: { kind: "not-required" },
        dimensions: [],
        measures: [
          {
            name: "revenue",
            aggregation,
            field: "amount",
            filters: [],
            label: "Revenue",
            description: "Revenue",
          },
          {
            name: "other",
            aggregation: "sum",
            field: "amount",
            filters: [],
            label: "Other",
            description: "Other",
          },
        ],
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
          path: "/orders",
        },
      },
    ],
  }).contract;
  const schema = {
    database: "analytics",
    truncated: false,
    tables: [
      {
        name: "orders",
        comment: "",
        supported: true,
        engine: "MergeTree",
        columns: [{ name: "amount", type: "Float64", comment: "", supported: true }],
      },
    ],
  };
  const fingerprint = measureCheckFingerprint(contract, schema);
  return {
    projectId: "env",
    deploymentDraftId: "draft",
    revision: 4,
    name: "Draft",
    contract,
    schema: {
      ...schema,
      measureChecks: contract.datasets[0]!.measures.flatMap((measure) =>
        (["M1", "M2"] as const).map((check) => ({
          check,
          dataset: "orders",
          measure: measure.name,
          applicable: true,
          outcome: "passed" as const,
          reason: "Verified",
          fingerprint,
          proof: { sql: "SELECT count()", result: { value: "12" }, at: "2026-10-24T10:02:00.000Z" },
        })),
      ),
    },
    businessProfile: {},
    archived: false,
    createdByUserId: "user",
    updatedAt: new Date(at),
  };
}
const propose = (change: DocumentEdit["change"] = "override") =>
  makeDocumentProposal({
    id: "11111111-1111-4111-8111-111111111111",
    draft: documentDraft(),
    edit: { ...edit, change },
    entries: [fact],
    userId: "user",
    at,
  });
const apply = (proposal = propose()) =>
  resolveDocumentProposal({
    draft: documentDraft(),
    entries: [fact],
    proposal,
    answer: "apply",
    acknowledged: [fact.id],
    userId: "reviewer",
    at: later,
  });

describe("document decisions", () => {
  it("comments become explicit customer context, without claiming proof or contradicting facts", () => {
    const proposal = propose("comment");
    expect(proposal.status).toBe("proposed");
    expect(proposal.contradictions).toEqual([]);
    const decision = apply(proposal).entry!;
    expect(decision).toMatchObject({
      kind: "decision",
      confidence: "medium",
      proof: null,
      document: { state: "comment" },
    });
    expect(
      publicationEligibility(documentDraft(), [fact, decision]).ready.map(
        (measure) => measure.measure,
      ),
    ).toContain("revenue");
  });
  it("shows retained measured proof before an override can be explicitly applied", () => {
    const proposal = propose();
    expect(proposal.contradictions).toEqual([
      { entryId: fact.id, claim: fact.claim, evidence: fact.evidence, proof: fact.proof },
    ]);
    expect(() =>
      resolveDocumentProposal({
        draft: documentDraft(),
        entries: [fact],
        proposal,
        answer: "apply",
        acknowledged: [],
        userId: "user",
        at: later,
      }),
    ).toThrow(/acknowledge/);
    const decision = apply(proposal).entry!;
    expect(decision).toMatchObject({
      confidence: "low",
      proof: null,
      document: { state: "pending-model-review", contradicts: [fact.id] },
    });
    const eligible = publicationEligibility(documentDraft(), [fact, decision]);
    expect(eligible.held.find((held) => held.measure === "revenue")?.reasons.join(" ")).toMatch(
      /document override/,
    );
    expect(eligible.ready.map((measure) => measure.measure)).toEqual(["other"]);
    expect(fact.proof?.result).toEqual({ value: "private-proof-sample" });
  });
  it("cannot apply after evidence changes at the same working revision", () => {
    const source = documentDraft();
    const changed = { ...source, schema: { ...source.schema, measureChecks: [] } };
    expect(documentSourceFingerprint(changed, [fact])).not.toBe(propose().sourceFingerprint);
    expect(() =>
      resolveDocumentProposal({
        draft: changed,
        entries: [fact],
        proposal: propose(),
        answer: "apply",
        acknowledged: [fact.id],
        userId: "user",
        at: later,
      }),
    ).toThrow(/evidence changed/);
  });
  it("rejects foreign, empty or unrelated fact scopes", () => {
    for (const scope of [
      { tables: ["foreign"], measures: [] },
      { tables: [], measures: ["other.revenue"] },
      { tables: [], measures: [] },
    ])
      expect(() =>
        makeDocumentProposal({
          id: "id",
          draft: documentDraft(),
          edit: { ...edit, scope },
          entries: [fact],
          userId: "user",
          at,
        }),
      ).toThrow(/Choose current/);
    expect(() =>
      makeDocumentProposal({
        id: "id",
        draft: documentDraft(),
        edit: {
          ...edit,
          scope: { tables: [], measures: ["orders.other"] },
          targetEntryId: fact.id,
        },
        entries: [fact],
        userId: "user",
        at,
      }),
    ).toThrow(/section changed/);
  });
  it("can reject a stale proposal without creating accepted evidence", () => {
    const rejected = resolveDocumentProposal({
      draft: documentDraft("countDistinct"),
      entries: [fact],
      proposal: propose(),
      answer: "reject",
      acknowledged: [],
      userId: "user",
      at: later,
    });
    expect(rejected.status).toBe("rejected");
    expect(rejected.entry).toBeUndefined();
  });
  it("unrelated model edits and a generic recheck cannot clear a scoped override", () => {
    const applied = apply();
    const draft = documentDraft();

    expect(() =>
      resolveDocumentProposal({
        draft,
        entries: [fact, applied.entry!],
        proposal: applied,
        answer: "review",
        acknowledged: [],
        userId: "user",
        at: later,
      }),
    ).toThrow(/Change the affected/);
    expect(documentDecisionEntry(applied, later).confidence).toBe("low");
  });
  it("endpoint and display changes cannot resolve a definition contradiction", () => {
    const applied = apply();
    const draft = documentDraft();
    const contract = prepareProtocolDeploymentContract({
      ...draft.contract,
      datasets: draft.contract.datasets.map((dataset) => ({
        ...dataset,
        endpoint: { ...dataset.endpoint!, path: "/renamed" },
        measures: dataset.measures.map((measure) => ({
          ...measure,
          label: "Renamed",
          description: "New label",
        })),
      })),
    }).contract;
    expect(() =>
      resolveDocumentProposal({
        draft: { ...draft, contract },
        entries: [applied.entry!],
        proposal: applied,
        answer: "review",
        acknowledged: [],
        userId: "user",
        at: later,
      }),
    ).toThrow(/Change the affected/);
  });
  it("table overrides retain original measure holds after source changes", () => {
    const draft = documentDraft();
    const proposal = makeDocumentProposal({
      id: "11111111-1111-4111-8111-111111111111",
      edit: { ...edit, scope: { tables: ["orders"], measures: [] } },
      draft,
      entries: [fact],
      userId: "user",
      at,
    });
    const applied = apply(proposal);
    const contract = prepareProtocolDeploymentContract({
      ...draft.contract,
      datasets: draft.contract.datasets.map((dataset) => ({ ...dataset, source: "new_orders" })),
    }).contract;
    const renamed = { ...draft, contract };
    const held = publicationEligibility(renamed, [applied.entry!]).held;
    expect(held.find((measure) => measure.measure === "revenue")?.reasons.join(" ")).toMatch(
      /document override/,
    );
    expect(
      ledgerContext([applied.entry!], contract).find(
        (measure) => measure.measure === "orders.revenue",
      )?.confidence,
    ).toBe("low");
    expect(() =>
      resolveDocumentProposal({
        draft: renamed,
        entries: [applied.entry!],
        proposal: applied,
        answer: "review",
        acknowledged: [],
        userId: "user",
        at: later,
      }),
    ).toThrow(/fresh independent checks/);
  });
  it("requires fresh passing proof after scoped definition changes and explicit review", () => {
    const applied = apply();
    const draft = documentDraft("countDistinct");
    const reviewed = resolveDocumentProposal({
      draft,
      entries: [fact, applied.entry!],
      proposal: applied,
      answer: "review",
      acknowledged: [],
      userId: "user",
      at: "2026-10-24T10:03:00.000Z",
    });
    expect(reviewed.reviewedBy).toBe("user");
    expect(reviewed.entry).toMatchObject({
      confidence: "medium",
      proof: null,
      document: { state: "reviewed", contradicts: [fact.id] },
    });
    const missing = { ...draft, schema: { ...draft.schema, measureChecks: [] } };
    expect(() =>
      resolveDocumentProposal({
        draft: missing,
        entries: [fact, applied.entry!],
        proposal: applied,
        answer: "review",
        acknowledged: [],
        userId: "user",
        at: later,
      }),
    ).toThrow(/fresh independent/);
  });
  it("a member's confirmation of the current definition releases an applied override's hold", () => {
    const applied = apply();
    const draft = documentDraft();
    const key = `D:${applied.id}`;
    const revenue = (eligibility: ReturnType<typeof publicationEligibility>) =>
      eligibility.held.find((measure) => measure.measure === "revenue");
    expect(revenue(publicationEligibility(draft, [applied.entry!]))?.needsConfirmation).toContain(
      key,
    );
    const confirmed = {
      ...draft,
      schema: {
        ...draft.schema,
        measureConfirmations: [
          {
            dataset: "orders",
            measure: "revenue",
            checks: [key],
            fingerprint: measureConfirmationFingerprint(
              draft.contract,
              draft.schema,
              "orders",
              "revenue",
            )!,
            userId: "user",
            at: later,
          },
        ],
      },
    };
    expect(
      revenue(publicationEligibility(confirmed, [applied.entry!]))?.reasons.join(" ") ?? "",
    ).not.toMatch(/document override/);
  });
  it("proof rows, SQL and contradiction snapshots never enter provider context", () => {
    const context = JSON.stringify(ledgerContext([fact, apply().entry!], documentDraft().contract));
    expect(context).not.toContain("private-proof-sample");
    expect(context).not.toContain("SELECT");
    expect(context).not.toContain(fact.id);
    expect(context).toContain(edit.text);
  });
});

describe("document fingerprints across the contract 3 shape", () => {
  /** A contract as Postgres `jsonb` returns it: shorter keys first, then bytewise. */
  const jsonb = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(jsonb);
    if (typeof value !== "object" || value === null) return value;
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    entries.sort(([left], [right]) =>
      left.length !== right.length ? left.length - right.length : left < right ? -1 : 1,
    );
    return Object.fromEntries(entries.map(([key, item]) => [key, jsonb(item)]));
  };
  const draft = documentDraft();
  const stored = { ...draft, contract: jsonb(draft.contract) as typeof draft.contract };
  const upgraded = { ...stored, contract: upgradeContract2To3(stored.contract) };
  const revenue = { tables: [], measures: ["orders.revenue"] };

  // Recorded by the code before drafts were read in the contract 3 shape: these
  // literals must never be updated to make a test pass.
  it("keep the source fingerprint pending proposals recorded", () => {
    const recorded = "781e97b4be8dcfc0aee2f93b5b3ca0ac55c050df17beb95273bf616cb7f62a9a";
    expect(documentSourceFingerprint(stored, [fact])).toBe(recorded);
    expect(documentSourceFingerprint(upgraded, [fact])).toBe(recorded);
  });

  it("keep each definition's baseline fingerprint", () => {
    const recorded = "9700d821d8a36b505f1d86cf12d4bf1e2f9f5d87e189377cc5267798c2d52a6f";
    expect(scopedDefinitions(stored.contract, revenue)[0]!.fingerprint).toBe(recorded);
    expect(scopedDefinitions(upgraded.contract, revenue)[0]!.fingerprint).toBe(recorded);
  });

  it("see a filter change on a contract 3 shaped draft, so review can't pass without one", () => {
    const [orders] = upgraded.contract.datasets;
    const filtered = {
      ...upgraded.contract,
      datasets: [
        {
          ...orders!,
          allowedFilters: [{ name: "amount", field: "amount", operators: ["gte"] }],
        },
      ],
    } as never;
    expect(scopedDefinitions(filtered, revenue)[0]!.fingerprint).not.toBe(
      scopedDefinitions(upgraded.contract, revenue)[0]!.fingerprint,
    );
  });
});
