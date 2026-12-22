import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  lastFullMonth,
  numberCheckAlternatives,
  numberCheckFingerprint,
  numberCheckTargets,
  withNumberCheck,
  type NumberCheck,
} from "./number-checks";
import { numberCheckLedgerEntries } from "../ledger/number-check-ledger-records";

const measure = (name: string, label?: string) => ({
  name,
  ...(label ? { label } : {}),
  aggregation: "sum",
  field: "amount",
  filters: [],
});
const dataset = (name: string, measures: unknown[], extra: Record<string, unknown> = {}) => ({
  name,
  source: name,
  endpoint: { path: `/${name}`, tenant: { kind: "not-required" } },
  tenant: { kind: "not-required" },
  relationships: [],
  dimensions: [
    {
      name: "created_at",
      type: "timestamp",
      filterable: true,
      groupable: true,
      source: { kind: "column", column: "created_at" },
    },
    {
      name: "status",
      type: "string",
      filterable: true,
      groupable: true,
      source: { kind: "column", column: "status" },
    },
  ],
  filters: [
    { name: "created_at", field: "created_at", operators: ["gte", "lt"] },
    { name: "status", field: "status", operators: ["eq"] },
  ],
  measures,
  ...extra,
});
const contract = {
  datasets: [
    dataset("events", [measure("event_count", "Events")]),
    dataset("subscriptions", [measure("mrr", "MRR"), measure("seats", "Seats")]),
    dataset("invoices", [measure("revenue", "Revenue")]),
    dataset("tenants", [measure("tenant_count")], { endpoint: undefined }),
  ],
} as unknown as ProtocolDeploymentContract;
const now = new Date("2026-10-26T10:00:00Z");

describe("number checks", () => {
  it("uses the last full calendar month in UTC", () => {
    expect(lastFullMonth(now)).toEqual({
      from: "2026-09-01T00:00:00.000Z",
      to: "2026-10-01T00:00:00.000Z",
      period: "September 2026",
    });
  });

  it("offers measures the member named first, then one per exposed dataset", () => {
    const targets = numberCheckTargets(contract, "We watch MRR and churn.", now);
    expect(targets.map((target) => `${target.dataset}.${target.measure}`)).toEqual([
      "subscriptions.mrr",
      "events.event_count",
      "invoices.revenue",
    ]);
    expect(targets[0]).toMatchObject({
      label: "MRR",
      timeField: "created_at",
      timeFilter: "created_at",
      period: "September 2026",
    });
  });

  it("tries sampled filter values, other measures and other times when a number is wrong", () => {
    const schema = {
      database: "db",
      truncated: false,
      tables: [
        {
          name: "subscriptions",
          columns: [{ name: "status", stats: { distinct: 3, samples: ["active", "trialing"] } }],
        },
      ],
    } as unknown as DiscoveredSchema;
    const [target] = numberCheckTargets(contract, "MRR", now);
    expect(numberCheckAlternatives(contract, schema, target!)).toEqual([
      { kind: "filter", field: "status", value: "active" },
      { kind: "filter", field: "status", value: "trialing" },
      { kind: "measure", measure: "seats" },
    ]);
  });

  it("keeps one answer per measure and records it as a member statement", () => {
    const [target] = numberCheckTargets(contract, "MRR", now);
    const check = (verdict: NumberCheck["verdict"]): NumberCheck => ({
      ...target!,
      verdict,
      value: 58200,
      expected: verdict === "wrong" ? 42000 : undefined,
      fingerprint: numberCheckFingerprint(contract),
      at: "2026-10-26T10:00:00Z",
    });
    const base = { database: "db", truncated: false, tables: [] } as DiscoveredSchema;
    const schema = withNumberCheck(withNumberCheck(base, check("confirmed")), check("wrong"));
    expect(schema.numberChecks).toHaveLength(1);
    const [entry] = numberCheckLedgerEntries(schema, contract);
    expect(entry).toMatchObject({
      kind: "assumption",
      confidence: "low",
      status: "active",
      appliesTo: { measures: ["subscriptions.mrr"] },
    });
    expect(entry!.claim).toContain("should be 42000");
    expect(numberCheckLedgerEntries(withNumberCheck(base, check("skipped")), contract)).toEqual([]);
  });
});
