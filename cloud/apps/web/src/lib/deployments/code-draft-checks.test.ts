import { describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { GrainCheckResult } from "@hypequery/onboard-engine/grain-checks";
import { runMeasureChecks, type VerificationQuery } from "@hypequery/onboard-engine/measure-checks";
import {
  codeDraftChecksBlockedReason,
  runCodeDraftChecks,
  type CodeDraftCheckAccess,
} from "./code-draft-checks";

const RELEASE = "r".repeat(64);
const NOW = () => new Date("2026-11-02T12:00:00.000Z");

const schema: DiscoveredSchema = {
  database: "test",
  truncated: false,
  tables: [
    {
      name: "orders",
      supported: true,
      comment: "",
      engine: "MergeTree",
      partitionKey: "period",
      columns: [{ name: "amount", type: "Decimal(20,2)", supported: true, comment: "" }],
    },
    { name: "customers", supported: true, comment: "", engine: "MergeTree", columns: [] },
  ],
};

/** A code deploy: orders belongs to customers, with a derived measure over revenue. */
function codeContract(overrides: { rowResolution?: unknown } = {}): ProtocolDeploymentContract {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        tenant: { kind: "not-required" },
        ...overrides,
        dimensions: [],
        filters: [],
        measures: [
          { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
          {
            kind: "derived",
            name: "doubleRevenue",
            uses: [{ alias: "r", measure: "revenue" }],
            expression: { kind: "reference", name: "r" },
          },
        ],
        relationships: [
          {
            name: "customer",
            kind: "belongsTo",
            target: "customers",
            from: "customer_id",
            to: "id",
            queryable: true,
          },
        ],
      },
      {
        name: "customers",
        source: "customers",
        tenant: { kind: "not-required" },
        dimensions: [],
        filters: [],
        measures: [],
        relationships: [],
      },
    ],
  } as unknown as ProtocolDeploymentContract;
}

const row = (overrides: object = {}) =>
  JSON.stringify({
    primary_value: "30.00",
    secondary_value: "30.00",
    primary_rows: "3",
    secondary_rows: "3",
    populated: "3",
    parts: 2,
    ...overrides,
  });

/** ClickHouse stand-in: the real measure-check planner and comparison run over its answers. */
function access(query: VerificationQuery, grainChecks?: GrainCheckResult[]): CodeDraftCheckAccess {
  return {
    discover: async () => schema,
    grain: async (current) => (grainChecks ? { ...current, grainChecks } : current),
    measures: (current, contract) => runMeasureChecks(current, contract, query, () => 0),
  };
}

describe("code draft number checks", () => {
  it("shows the J1 failure when a code deploy's join inflates a total", async () => {
    // The join returns each order twice: the joined route counts 6 rows and doubles the sum.
    const query = vi.fn<VerificationQuery>(async (sql) =>
      sql.includes("JOIN") ? row({ secondary_value: "60.00", secondary_rows: "6" }) : row(),
    );
    const report = await runCodeDraftChecks(codeContract(), RELEASE, access(query), NOW);
    expect(report).toMatchObject({ status: "checked", releaseIdentity: RELEASE });
    expect(report.failures).toContainEqual({
      dataset: "orders",
      measure: "revenue",
      check: "J1",
      relationship: "customer",
      reason: "Joining customer changes its total, so rows are counted more than once.",
    });
    // The derived measure over it is held too, as on an app draft.
    expect(report.failures).toContainEqual(
      expect.objectContaining({ measure: "doubleRevenue", check: "uses" }),
    );
    expect(codeDraftChecksBlockedReason(report)).toBe(
      "2 measures fail hypequery's number checks. Fix them in code and deploy to this draft again.",
    );
  });

  it("holds a window or shift measure over a failing measure, and a derived one over that", async () => {
    const query = vi.fn<VerificationQuery>(async (sql) =>
      sql.includes("JOIN") ? row({ secondary_value: "60.00", secondary_rows: "6" }) : row(),
    );
    const base = codeContract();
    const [orders, customers] = base.datasets as unknown as Record<string, unknown>[];
    const timed = {
      ...base,
      datasets: [
        {
          ...orders,
          measures: [
            ...(orders!.measures as unknown[]),
            {
              kind: "window",
              name: "revenue7d",
              measure: "revenue",
              trailing: { amount: 7, unit: "day" },
            },
            {
              kind: "shift",
              name: "revenueLastYear",
              measure: "revenue",
              interval: { amount: 1, unit: "year" },
            },
            {
              kind: "derived",
              name: "weeklyShare",
              uses: [{ alias: "w", measure: "revenue7d" }],
              expression: { kind: "reference", name: "w" },
            },
          ],
        },
        customers,
      ],
    } as unknown as ProtocolDeploymentContract;
    const report = await runCodeDraftChecks(timed, RELEASE, access(query), NOW);
    for (const [measure, input] of [
      ["revenue7d", "revenue"],
      ["revenueLastYear", "revenue"],
      ["weeklyShare", "revenue7d"],
    ])
      expect(report.failures).toContainEqual({
        dataset: "orders",
        measure,
        check: "uses",
        reason: `Uses ${input}, which fails a number check.`,
      });
  });

  it("passes a code deploy whose totals agree", async () => {
    const report = await runCodeDraftChecks(
      codeContract(),
      RELEASE,
      access(async () => row()),
      NOW,
    );
    expect(report.failures).toEqual([]);
    expect(codeDraftChecksBlockedReason(report)).toBeNull();
  });

  it("lists checks that couldn't run without holding the draft", async () => {
    const report = await runCodeDraftChecks(
      codeContract(),
      RELEASE,
      access(async () => {
        throw new Error("refused");
      }),
      NOW,
    );
    expect(report.failures).toEqual([]);
    expect(report.unverified.map((item) => item.check)).toEqual(
      expect.arrayContaining(["M1", "M2", "J1"]),
    );
    expect(codeDraftChecksBlockedReason(report)).toBeNull();
  });

  it("holds row totals on a grain finding unless the dataset reads current rows", async () => {
    const finding: GrainCheckResult = {
      id: "G2",
      table: "orders",
      status: "finding",
      applicable: true,
      checkedAt: NOW().toISOString(),
      scope: { kind: "bounded-rows", maxRows: 10_000 },
      summary: "Sampled orders rows repeat their sorting key.",
    };
    const raw = await runCodeDraftChecks(
      codeContract(),
      RELEASE,
      access(async () => row(), [finding]),
      NOW,
    );
    expect(raw.failures).toContainEqual(
      expect.objectContaining({ dataset: "orders", measure: "revenue", check: "G2" }),
    );
    const resolved = await runCodeDraftChecks(
      codeContract({ rowResolution: { kind: "final", engine: "replacing" } }),
      RELEASE,
      access(async () => row(), [finding]),
      NOW,
    );
    expect(resolved.failures.some((item) => item.check === "G2")).toBe(false);
  });

  it("reports the checks as unavailable when ClickHouse can't be read", async () => {
    const report = await runCodeDraftChecks(
      codeContract(),
      RELEASE,
      { ...access(async () => row()), discover: async () => Promise.reject(new Error("down")) },
      NOW,
    );
    expect(report).toMatchObject({ status: "unavailable", failures: [] });
    // Checks that couldn't run are not a pass: publishing waits for a run that checks.
    expect(codeDraftChecksBlockedReason(report)).toMatch(/haven't run on this draft/);
  });
});
