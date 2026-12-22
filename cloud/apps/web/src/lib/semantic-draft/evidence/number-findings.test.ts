import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { OnboardingIssue } from "../issues/issues";
import { numberFindings } from "./number-findings";

const column = (name: string, type: string, distinct?: number) => ({
  name,
  type,
  comment: "",
  supported: true,
  ...(distinct ? { stats: { distinct } } : {}),
});
const schema = {
  database: "hq_saas",
  truncated: false,
  tables: [
    {
      name: "users",
      comment: "",
      supported: true,
      columns: [column("user_id", "String"), column("is_internal", "Bool")],
    },
    {
      name: "subscriptions",
      comment: "",
      supported: true,
      columns: [
        column("mrr", "Decimal(18, 2)"),
        column("seats", "UInt32"),
        column("currency", "LowCardinality(String)", 11),
      ],
    },
    {
      name: "events",
      comment: "",
      supported: true,
      columns: [column("test_score", "UInt8"), column("amount", "Float64")],
    },
  ],
} as unknown as DiscoveredSchema;

const filter = (field: string, value: unknown) => ({
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name: field },
  right: { kind: "literal", value },
});
const dataset = (name: string, measures: unknown[], extra: object = {}) => ({
  name,
  source: name,
  tenant: { kind: "not-required" },
  dimensions: [],
  filters: [],
  relationships: [],
  measures,
  ...extra,
});
const contract = (datasets: unknown[]) =>
  ({ kind: "hypequery-deployment", version: 2, datasets }) as unknown as ProtocolDeploymentContract;
const users = (filters: unknown[] = []) =>
  dataset("users", [
    { name: "user_count", aggregation: "countDistinct", field: "user_id", filters },
  ]);
const subscriptions = (filters: unknown[] = []) =>
  dataset("subscriptions", [
    { name: "mrr", aggregation: "sum", field: "mrr", filters },
    { name: "seats", aggregation: "sum", field: "seats", filters },
  ]);

describe("numberFindings", () => {
  it("leaves quantities such as seats out of a mixed-currency finding", () => {
    const mixed = numberFindings(schema, contract([subscriptions()])).find(
      (finding) => finding.kind === "mixed-units",
    );
    expect(mixed?.measures).toEqual(["subscriptions.mrr"]);
    // Each option says what it changes in the model.
    expect(mixed?.ask?.explains?.["Split totals by currency"]).toMatch(/measures stay the same/);
    expect(Object.keys(mixed?.ask?.explains ?? {})).toEqual(mixed?.ask?.options);
  });
  it("turns staff flags and mixed currencies into questions with concrete options", () => {
    const findings = numberFindings(schema, contract([users(), subscriptions()]));
    expect(findings.map((finding) => finding.id)).toEqual([
      "internal-rows:users.is_internal",
      "mixed-units:subscriptions.currency",
    ]);
    const [staff, money] = findings;
    expect(staff).toMatchObject({
      measures: ["users.user_count"],
      ask: { options: ["Exclude them", "Include them"], recommended: "Exclude them" },
      addressed: false,
    });
    expect(staff!.fix!.request).toContain("is_internal = false");
    expect(money!.summary).toContain("11 currencies");
    expect(money!.ask).toMatchObject({
      options: ["Split totals by currency", "Pick one currency", "Leave as is"],
      recommended: "Split totals by currency",
    });
  });

  it("ignores flags that aren't booleans and tables nothing models", () => {
    const findings = numberFindings(schema, contract([dataset("events", [])]));
    expect(findings).toEqual([]);
  });

  it("is addressed by a measure filter or a recorded choice naming the column", () => {
    const filtered = numberFindings(
      schema,
      contract([users([filter("is_internal", false)]), subscriptions()]),
      { conventions: "subscriptions.currency totals are split by currency." },
    );
    expect(filtered.every((finding) => finding.addressed)).toBe(true);
  });

  it("keeps versioned rows only while a dataset still reads raw rows, with no question", () => {
    const issue = {
      id: "versioned:users",
      kind: "versioned",
      table: "users",
      finding: "users can keep more than one row per record.",
      effect: "Counting raw rows counts earlier versions.",
    } as unknown as OnboardingIssue;
    const raw = numberFindings(schema, contract([users()]), {}, [issue]);
    expect(raw.at(-1)).toMatchObject({ id: "versioned:users", addressed: false });
    expect(raw.at(-1)!.ask).toBeUndefined();
    const current = numberFindings(
      schema,
      contract([{ ...users(), rowResolution: { kind: "replacing" } }]),
      {},
      [issue],
    );
    expect(current.some((finding) => finding.kind === "versioned")).toBe(false);
  });
});
