import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { SamplePolicy } from "@hypequery/onboard-engine/sample-policy";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import {
  LEDGER_FAMILIES,
  agentLedger,
  agentLedgerEntrySchema,
  ledgerFamily,
  withheldValues,
  type LedgerFamily,
} from "./agent-evidence";

/** Every family a `logicalKey:` in the app's code writes, read from the source. */
function writtenFamilies(): Set<string> {
  const root = join(__dirname, "../../..");
  const families = new Set<string>();
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        visit(path);
        continue;
      }
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
      const source = readFileSync(path, "utf8");
      for (const match of source.matchAll(/logicalKey:([\s\S]*?),\n/g)) {
        for (const literal of match[1]!.matchAll(/[`"]([a-z][a-z-]*):/g)) families.add(literal[1]!);
      }
    }
  };
  visit(root);
  return families;
}

// Values a sampled column (`users.email`, detected as an email; `users.plan`,
// not detected) and the checks recorded. None may reach a model unless the
// policy sends that column.
const EMAIL = "ann@example.com";
const PLAN = "enterprise-gold";
const SPLIT = "trial-basic";
const GRAIN = "order-key-778";
const PROOF = "SELECT secret_proof_marker";

const schema = {
  database: "default",
  truncated: false,
  tables: [
    {
      name: "users",
      engine: "MergeTree",
      comment: "",
      columns: [
        {
          name: "email",
          type: "String",
          comment: "",
          supported: true,
          stats: { distinct: 3, samples: [EMAIL], patterns: ["email"] },
        },
        {
          name: "plan",
          type: "String",
          comment: "",
          supported: true,
          stats: { distinct: 2, samples: [PLAN, SPLIT] },
        },
      ],
    },
    {
      name: "orders",
      engine: "ReplacingMergeTree",
      comment: "",
      columns: [{ name: "order_key", type: "String", comment: "", supported: true }],
    },
  ],
  analysis: {
    findings: [
      {
        id: "statuses:users",
        table: "users",
        column: "plan",
        samples: [PLAN],
        kind: "grain",
        finding: `Plans include ${PLAN}.`,
        evidence: "sample",
        proposedDefault: "Keep",
        effect: "None",
      },
    ],
  },
  joinCandidates: {
    candidates: [
      {
        id: "orders.user_id->users.id",
        split: {
          table: "users",
          column: "plan",
          groups: [{ value: SPLIT, childRows: 3, matchedRows: 3 }],
          truncated: false,
          conditional: true,
        },
      },
    ],
  },
  grainChecks: [
    {
      id: "G2",
      table: "orders",
      examples: { columns: ["order_key"], rows: [[GRAIN]] },
    },
  ],
} as unknown as DiscoveredSchema;

const base = {
  evidence: "Bounded sample.",
  confidence: "medium",
  impact: "Review it.",
  appliesTo: { tables: ["users"], measures: [] },
  status: "active",
  fingerprint: "fingerprint-marker",
  recordedAt: "2026-11-01T00:00:00.000Z",
} as const;

/** One entry of each family, carrying every value above in its text and proof. */
const FIXTURES: Record<LedgerFamily, OnboardingEntry> = {
  finding: {
    ...base,
    logicalKey: "finding:statuses:users",
    kind: "fact",
    claim: `Plans include ${PLAN}.`,
    proof: null,
  } as unknown as OnboardingEntry,
  decision: {
    ...base,
    logicalKey: "decision:statuses:users",
    kind: "decision",
    claim: `Exclude ${EMAIL} and ${PLAN} rows.`,
    proof: null,
  } as unknown as OnboardingEntry,
  measure: {
    ...base,
    logicalKey: "measure:orders.revenue:M1",
    kind: "fact",
    claim: `M1: routes differ for ${PLAN}.`,
    proof: { sql: PROOF, result: { rows: [[EMAIL]] }, at: base.recordedAt },
    check: { id: "M1", outcome: "failed", applicable: true },
  } as unknown as OnboardingEntry,
  grain: {
    ...base,
    logicalKey: "grain:G2:orders",
    kind: "fact",
    claim: `Repeated key ${GRAIN}.`,
    proof: { sql: PROOF, result: { examples: [[GRAIN]] }, at: base.recordedAt },
    check: { id: "G2", outcome: "skipped", reason: `Timed out near ${GRAIN}.` },
  } as unknown as OnboardingEntry,
  confirmation: {
    ...base,
    logicalKey: "confirmation:orders.revenue",
    kind: "decision",
    claim: "A member reviewed this measure's definition and said it looks right.",
    proof: null,
  } as unknown as OnboardingEntry,
  semantics: {
    ...base,
    logicalKey: "semantics:dictionary:users.plan",
    kind: "fact",
    claim: "A bounded customer-only value dictionary is available for review.",
    proof: { result: { values: [PLAN, SPLIT, EMAIL] }, at: base.recordedAt },
    confidenceCeiling: "medium",
  } as unknown as OnboardingEntry,
  "join-candidate": {
    ...base,
    logicalKey: "join-candidate:orders.user_id->users.id",
    kind: "assumption",
    claim: `orders.user_id → users.id: proposed. Matches only where users.plan is ${SPLIT}.`,
    proof: { sql: PROOF, result: { matched: 3 }, at: base.recordedAt },
  } as unknown as OnboardingEntry,
  anchor: {
    ...base,
    logicalKey: "anchor:orders.revenue",
    kind: "assumption",
    claim: "Customer anchor for orders.revenue: matched.",
    proof: { result: { anchor: EMAIL }, at: base.recordedAt },
  } as unknown as OnboardingEntry,
  "number-check": {
    ...base,
    logicalKey: "number-check:orders.revenue",
    kind: "assumption",
    claim: "A member confirmed Revenue for October (1,204) looks right.",
    proof: { result: { value: 1204 }, at: base.recordedAt },
  } as unknown as OnboardingEntry,
  "document-comment": {
    ...base,
    logicalKey: "document-comment:proposal-1",
    kind: "decision",
    claim: `Ignore ${EMAIL}.`,
    proof: null,
    document: {
      proposalId: "proposal-1",
      document: "glossary",
      section: "Users",
      change: "comment",
      contradicts: [],
      state: "comment",
    },
  } as unknown as OnboardingEntry,
  "document-override": {
    ...base,
    logicalKey: "document-override:glossary:Users:hash",
    kind: "decision",
    claim: `Customers on ${PLAN} are internal.`,
    proof: null,
    document: {
      proposalId: "proposal-2",
      document: "glossary",
      section: "Users",
      change: "override",
      contradicts: ["entry-1"],
      state: "pending-model-review",
    },
  } as unknown as OnboardingEntry,
};
const entries = Object.values(FIXTURES).map((entry, index) => ({ ...entry, id: `entry-${index}` }));

const POLICIES: Record<string, { policy: SamplePolicy; sent: string[]; held: string[] }> = {
  all: { policy: { mode: "all", overrides: [] }, sent: [EMAIL, PLAN, SPLIT], held: [] },
  detected: { policy: { mode: "detected", overrides: [] }, sent: [PLAN, SPLIT], held: [EMAIL] },
  none: { policy: { mode: "none", overrides: [] }, sent: [], held: [EMAIL, PLAN, SPLIT] },
  overrides: {
    policy: {
      mode: "detected",
      overrides: [
        { table: "users", column: "email", send: true },
        { table: "users", column: "plan", send: false },
      ],
    },
    sent: [EMAIL],
    held: [PLAN, SPLIT],
  },
};

describe("the evidence ledger for an agent", () => {
  it("vets every family the code writes, and only those", () => {
    expect([...writtenFamilies()].sort()).toEqual(Object.keys(LEDGER_FAMILIES).sort());
  });

  it("leaves out an entry of a family nobody vetted, and counts it", () => {
    const unknown = { ...entries[0]!, logicalKey: `new-kind:${EMAIL}`, claim: EMAIL };
    expect(ledgerFamily(unknown.logicalKey)).toBeNull();
    const result = agentLedger([unknown], schema, POLICIES.all!.policy);
    expect(result).toEqual({ entries: [], omitted: 1 });
  });

  for (const [name, { policy, sent, held }] of Object.entries(POLICIES)) {
    describe(`under the "${name}" sample policy`, () => {
      const result = agentLedger(entries, schema, policy);

      it("keeps every family's entry and never its proof, SQL or fingerprint", () => {
        expect(result.omitted).toBe(0);
        expect(result.entries.map((entry) => entry.family).sort()).toEqual(
          Object.keys(LEDGER_FAMILIES).sort(),
        );
        const text = JSON.stringify(result);
        expect(text).not.toContain("secret_proof_marker");
        expect(text).not.toContain("fingerprint-marker");
        // Values only a check recorded (grain examples, a value dictionary) never leave.
        expect(text).not.toContain(GRAIN);
        expect(text).not.toContain("1204");
        for (const entry of result.entries) {
          expect(agentLedgerEntrySchema.strict().parse(entry)).toEqual(entry);
          expect(entry.hasProof).toBe(FIXTURES[entry.family as LedgerFamily].proof !== null);
          expect(entry.withheld.includes("proof")).toBe(entry.hasProof);
        }
      });

      it("cuts out each value the policy withholds, marks it, and keeps the rest", () => {
        const text = JSON.stringify(result.entries);
        for (const value of held) expect(text).not.toContain(value);
        for (const value of sent) expect(text).toContain(value);
        for (const entry of result.entries) {
          const raw = JSON.stringify(FIXTURES[entry.family as LedgerFamily], (key, value) =>
            key === "proof" ? undefined : value,
          );
          const cut = [...held, GRAIN].some((value) => raw.includes(value));
          expect(entry.withheld.includes("sample-values")).toBe(cut);
          if (cut) expect(JSON.stringify(entry)).toContain("[withheld]");
        }
      });
    });
  }

  it("leaves out a superseded entry, whose values the current schema no longer lists", () => {
    // Recorded before a rescan: nothing in today's schema names this value.
    const gone = "legacy-plan-551";
    expect(JSON.stringify(schema)).not.toContain(gone);
    const superseded = {
      ...FIXTURES["join-candidate"],
      id: "entry-old",
      status: "superseded",
      claim: `orders.user_id → users.id: proposed. Matches only where users.plan is ${gone}.`,
    } as OnboardingEntry;
    for (const { policy } of Object.values(POLICIES)) {
      const result = agentLedger([...entries, superseded], schema, policy);
      expect(result.omitted).toBe(1);
      expect(result.entries.map((entry) => entry.id)).not.toContain("entry-old");
      expect(JSON.stringify(result)).not.toContain(gone);
    }
  });

  it("leaves out a stale entry too: its fingerprint no longer matches the schema it quotes", () => {
    const gone = "legacy-sku-8812";
    expect(JSON.stringify(schema)).not.toContain(gone);
    const stale = {
      ...FIXTURES["join-candidate"],
      id: "entry-stale",
      status: "stale",
      claim: `orders.user_id → users.id: proposed. Matches only where users.plan is ${gone}.`,
    } as OnboardingEntry;
    for (const { policy } of Object.values(POLICIES)) {
      const result = agentLedger([...entries, stale], schema, policy);
      expect(result.omitted).toBe(1);
      expect(JSON.stringify(result)).not.toContain(gone);
    }
  });

  it("replaces an unmeasured join's raw error text with a fixed sentence", () => {
    const quoted = "cust-9917-private";
    const failed = {
      ...FIXTURES["join-candidate"],
      proof: null,
      claim: `orders.user_id → users.id: skipped. Code: 53. DB::Exception: Cannot parse string '${quoted}' as UInt64. No relationship was established.`,
    } as OnboardingEntry;
    const result = agentLedger([failed], schema, POLICIES.all!.policy);
    expect(result.entries[0]).toMatchObject({
      claim:
        "orders.user_id → users.id: skipped. The join couldn't be measured. No relationship was established.",
      withheld: ["error-text"],
    });
    expect(JSON.stringify(result)).not.toContain(quoted);
    // A measured candidate's own reason, and the fixed budget message, are kept.
    const kept = agentLedger(
      [
        entries.find((entry) => entry.logicalKey.startsWith("join-candidate:"))!,
        {
          ...failed,
          claim:
            "orders.user_id → users.id: skipped. Query budget exhausted; no relationship was established.",
        },
      ],
      schema,
      POLICIES.all!.policy,
    ).entries;
    expect(kept[0]?.claim).toContain(`Matches only where users.plan is ${SPLIT}.`);
    expect(kept[1]?.claim).toContain("Query budget exhausted");
    expect(kept.flatMap((entry) => entry.withheld)).toEqual(["proof"]);
  });

  it("cuts a full schema's withheld samples from a long ledger quickly", () => {
    // Discovery's ceiling: 20 tables x 30 columns x 3 samples, all withheld under "none".
    const sample = (table: number, column: number, index: number) =>
      `value-${table}-${column}-${index}-x${(table * 7919 + column * 104729 + index).toString(36)}`;
    const large = {
      database: "default",
      truncated: false,
      tables: Array.from({ length: 20 }, (_, table) => ({
        name: `table_${table}`,
        engine: "MergeTree",
        comment: "",
        columns: Array.from({ length: 30 }, (_, column) => ({
          name: `column_${column}`,
          type: "String",
          comment: "",
          supported: true,
          stats: { distinct: 3, samples: [0, 1, 2].map((index) => sample(table, column, index)) },
        })),
      })),
    } as unknown as DiscoveredSchema;
    const policy = POLICIES.none!.policy;
    expect(withheldValues(large, policy).size).toBe(1800);
    const many = Array.from({ length: 300 }, (_, index) => ({
      ...entries[0]!,
      id: `entry-many-${index}`,
      claim: `Plans include ${sample(index % 20, index % 30, index % 3)} and ${sample(19, 29, 2)}, across a sentence about as long as a real claim usually is.`,
    }));
    const started = performance.now();
    const result = agentLedger(many, large, policy);
    const elapsed = performance.now() - started;
    expect(result.entries).toHaveLength(300);
    for (const entry of result.entries) {
      expect(entry.claim).toBe(
        "Plans include [withheld] and [withheld], across a sentence about as long as a real claim usually is.",
      );
      expect(entry.withheld).toEqual(["sample-values"]);
    }
    // A pattern per value took minutes here; one pattern takes milliseconds.
    expect(elapsed).toBeLessThan(2000);
  });

  it("prefers the longer of two withheld values that start at the same place", () => {
    const nested = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [
            {
              ...schema.tables[0]!.columns[1]!,
              stats: { distinct: 2, samples: ["gold", "gold plus"] },
            },
          ],
        },
      ],
      analysis: undefined,
      joinCandidates: undefined,
      grainChecks: undefined,
    } as DiscoveredSchema;
    const [entry] = agentLedger(
      [{ ...entries[0]!, claim: "Plans are gold plus, then gold." }],
      nested,
      POLICIES.none!.policy,
    ).entries;
    expect(entry?.claim).toBe("Plans are [withheld], then [withheld].");
  });

  it("reads withheld values exactly where the provider-safe schema drops them", () => {
    expect([...withheldValues(schema, POLICIES.all!.policy)]).toEqual([GRAIN]);
    expect([...withheldValues(schema, POLICIES.detected!.policy)].sort()).toEqual(
      [EMAIL, GRAIN].sort(),
    );
    expect([...withheldValues(schema, POLICIES.none!.policy)].sort()).toEqual(
      [EMAIL, PLAN, SPLIT, GRAIN].sort(),
    );
  });

  it("cuts a value only where it stands as a whole token", () => {
    const short = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [{ ...schema.tables[0]!.columns[1]!, stats: { distinct: 1, samples: ["US"] } }],
        },
      ],
      analysis: undefined,
      joinCandidates: undefined,
      grainChecks: undefined,
    } as DiscoveredSchema;
    const [entry] = agentLedger(
      [{ ...entries[0]!, claim: "US rows; USD amounts; BUSINESS plans." }],
      short,
      POLICIES.none!.policy,
    ).entries;
    expect(entry?.claim).toBe("[withheld] rows; USD amounts; BUSINESS plans.");
  });
});
