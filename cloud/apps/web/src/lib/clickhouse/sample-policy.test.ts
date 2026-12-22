import { describe, expect, it, vi } from "vitest";
vi.mock("@/auth", () => ({ auth: {} }));
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));
import { semanticDraftSystemPrompt } from "@/lib/assistant/chat";
import {
  samplePatterns,
  schemaForAssistant,
  type SamplePolicy,
} from "@hypequery/onboard-engine/sample-policy";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: [
    {
      name: "events",
      comment: "",
      supported: true,
      columns: [
        {
          name: "properties",
          type: "String",
          comment: "",
          supported: true,
          stats: {
            distinct: 2,
            samples: ['{"contact":"alice@example.com"}'],
            sampleLengths: [31],
            patterns: ["email"],
          },
        },
        {
          name: "api_key",
          type: "String",
          comment: "",
          supported: true,
          stats: { distinct: 1, samples: ["private-secret"] },
        },
        {
          name: "status",
          type: "String",
          comment: "",
          supported: true,
          stats: { distinct: 2, samples: ["paid", "void"] },
        },
      ],
    },
  ],
};
describe("customer sample policy provider boundary", () => {
  it.each(["all", "detected", "none"] as const)(
    "removes complete join proposals, numeric proofs and temporary fan-out results under %s",
    (mode) => {
      const enriched: DiscoveredSchema = {
        ...schema,
        joinCandidates: {
          fingerprint: "private-fingerprint",
          queries: 1,
          omitted: 0,
          at: "now",
          candidates: [
            {
              id: "private-candidate",
              child: { table: "events", column: "id" },
              parent: { table: "customers", column: "id" },
              sources: ["name"],
              entityNameMatch: false,
              outcome: "proposed",
              reason: "private-derived-statistic",
              fingerprint: "private-fingerprint",
              proof: { sql: "private-join-sql", result: { customerPrivateCount: 7 }, at: "now" },
            },
          ],
        },
      };
      const prompt = semanticDraftSystemPrompt(enriched, { mode, overrides: [] });
      expect(prompt).not.toContain("private-join-sql");
      expect(prompt).not.toContain("private-derived-statistic");
      expect(prompt).not.toContain("private-fingerprint");
      expect(prompt).not.toContain("customerPrivateCount");
      expect(prompt).not.toContain("joinCandidates");
      expect(enriched.joinCandidates?.candidates[0]?.proof?.sql).toBe("private-join-sql");
    },
  );

  it.each(["detected", "all", "none"] as const)(
    "never sends grain proof or direct examples under policy %s",
    (mode) => {
      const proof = { sql: "SELECT 'customer-only-sql'", result: { rows: 2 } };
      const examples = { columns: ["name"], rows: [["customer-only-value"]] };
      const enriched: DiscoveredSchema = {
        ...schema,
        grainChecks: [
          {
            id: "G2",
            table: "events",
            status: "finding",
            checkedAt: "2026-10-23T00:00:00Z",
            scope: { kind: "bounded-rows", maxRows: 10000 },
            summary: "Measured variation",
            proof,
            examples,
          },
        ],
        analysis: {
          queries: 1,
          elapsedMs: 1,
          checkedTables: [],
          skippedTables: [],
          findings: [
            {
              id: "grain:events",
              table: "events",
              kind: "grain",
              evidence: "sample",
              finding: "Measured variation",
              proposedDefault: "Hold",
              effect: "Check totals",
              proof,
              examples,
            },
          ],
        },
      };
      const prompt = semanticDraftSystemPrompt(enriched, { mode, overrides: [] });
      expect(prompt).not.toContain("customer-only");
      expect(prompt).not.toContain("grainChecks");
      expect(prompt).not.toContain('"proof"');
      expect(prompt).not.toContain('"examples"');
      expect(prompt).toContain("Measured variation");
      expect(enriched.grainChecks?.[0]?.examples).toEqual(examples);
    },
  );

  it("blocks whole detected and named columns in the actual default provider prompt", () => {
    const prompt = semanticDraftSystemPrompt(schema);
    expect(prompt).not.toContain("alice@example.com");
    expect(prompt).not.toContain("private-secret");
    expect(prompt).toContain('"paid"');
    expect(prompt).toContain('"distinct":2');
  });
  it("filters structured first-pass samples by the same source column policy", () => {
    const enriched: DiscoveredSchema = {
      ...schema,
      analysis: {
        queries: 0,
        elapsedMs: 0,
        checkedTables: [],
        skippedTables: [],
        findings: [
          {
            id: "statuses:events:properties",
            kind: "statuses",
            evidence: "sample",
            proposedDefault: "Hold",
            effect: "Status choice",
            table: "events",
            column: "properties",
            finding: "Mixed statuses",
            samples: ["alice@example.com"],
          },
          {
            id: "statuses:events:status",
            kind: "statuses",
            evidence: "sample",
            proposedDefault: "Hold",
            effect: "Status choice",
            table: "events",
            column: "status",
            finding: "Mixed statuses",
            samples: ["paid", "void"],
          },
        ],
      },
    };
    const prompt = semanticDraftSystemPrompt(enriched);
    expect(prompt).not.toContain("alice@example.com");
    expect(prompt).toContain('"paid"');
    expect(semanticDraftSystemPrompt(enriched, { mode: "none", overrides: [] })).not.toContain(
      '"samples"',
    );
  });
  it("None emits no samples while retaining distinct counts, lengths and pattern labels", () => {
    const filtered = schemaForAssistant(schema, {
      mode: "none",
      overrides: [{ table: "events", column: "properties", send: true }],
    });
    const prompt = semanticDraftSystemPrompt(schema, { mode: "none", overrides: [] });
    expect(prompt).not.toContain('"samples"');
    expect(prompt).not.toContain('"paid"');
    expect(filtered.tables[0]!.columns[0]!.stats).toEqual({
      distinct: 2,
      sampleLengths: [31],
      patterns: ["email"],
    });
  });
  it("honors explicit customer inclusion and exclusion and does not mutate stored customer values", () => {
    const policy: SamplePolicy = {
      mode: "detected",
      overrides: [
        { table: "events", column: "properties", send: true },
        { table: "events", column: "status", send: false },
      ],
    };
    const filtered = schemaForAssistant(schema, policy);
    expect(filtered.tables[0]!.columns[0]!.stats?.samples).toEqual(
      schema.tables[0]!.columns[0]!.stats?.samples,
    );
    expect(filtered.tables[0]!.columns[2]!.stats).not.toHaveProperty("samples");
    expect(schema.tables[0]!.columns[2]!.stats?.samples).toEqual(["paid", "void"]);
    expect(semanticDraftSystemPrompt(schema, { mode: "all", overrides: [] })).toContain(
      "alice@example.com",
    );
  });
  it("rechecks old stored samples without detection metadata", () => {
    const old = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [
            {
              ...schema.tables[0]!.columns[0]!,
              stats: { distinct: 1, samples: ["alice@example.com"] },
            },
          ],
        },
      ],
    };
    expect(semanticDraftSystemPrompt(old)).not.toContain("alice@example.com");
  });
  it.each([
    ["person@example.com", "email"],
    ["192.168.1.1", "ip"],
    ["2001:db8::1", "ip"],
    ["::1", "ip"],
    ["+44 7700 900123", "phone-or-card"],
    ["4242 4242 4242 4242", "phone-or-card"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature", "jwt"],
    ['{"nested":[{"contact":"alice\\u0040example.com"}]}', "email"],
    ['{"nested":{"api_token":"short-but-sensitive"}}', "sensitive-json-field"],
    ["call +1 (555) 010-9999 after 5", "phone-or-card"],
    ["sk_live_abcdefghijklmnop", "token"],
  ])("detects %s in code", (value, kind) => expect(samplePatterns(value)).toContain(kind));
  it.each([
    "2026-10-23 10:00:00",
    "2026-10-23T10:00:00.000Z",
    "10:00:00",
    "1792757054340",
    "123456789012",
    "4f3c2a10-9b8e-4d7c-a6b5-1234567890ab",
    "customer_lifetime_value_in_euros_total",
    "Enum8('paid' = 1, 'void' = 2)",
  ])("does not flag ordinary values such as %s", (value) =>
    expect(samplePatterns(value)).toEqual([]),
  );
});

it.each(["all", "detected", "none"] as const)(
  "never sends measure proof to a provider in %s mode",
  (mode) => {
    const withProof = {
      ...schema,
      measureChecks: [
        {
          proof: {
            sql: "private proof SQL",
            result: { email: "private-proof@example.com" },
            at: "secret-time",
          },
        },
      ],
    } as unknown as DiscoveredSchema;
    expect(JSON.stringify(schemaForAssistant(withProof, { mode, overrides: [] }))).not.toContain(
      "private-proof",
    );
    expect(JSON.stringify(schemaForAssistant(withProof, { mode, overrides: [] }))).not.toContain(
      "private proof SQL",
    );
    expect(semanticDraftSystemPrompt(withProof, { mode, overrides: [] })).not.toContain(
      "secret-time",
    );
  },
);

describe.each(["all", "detected", "none"] as const)("anchor privacy under %s", (mode) => {
  it("removes the complete anchor, source, semantic filters and result proof", () => {
    const withAnchor = {
      ...schema,
      anchorSearch: {
        anchor: { value: "private-anchor-number", source: "private-dashboard" },
        variants: [{ value: "private-result", query: { filters: ["private-filter"] } }],
      },
    } as unknown as DiscoveredSchema;
    const serialized = JSON.stringify(schemaForAssistant(withAnchor, { mode, overrides: [] }));
    expect(serialized).not.toContain("private-anchor-number");
    expect(serialized).not.toContain("private-dashboard");
    expect(serialized).not.toContain("private-result");
    expect(serialized).not.toContain("private-filter");
  });
});
