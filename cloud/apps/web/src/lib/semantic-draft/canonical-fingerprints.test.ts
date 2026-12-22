import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { anchorFingerprint } from "./checks/anchor-search";
import { measureConfirmationFingerprint } from "./checks/measure-confirmations";
import { EMPTY_CONTRACT } from "./contract/draft-contract";
import { applyTool } from "./tools/tools";
import { upgradeContract2To3 } from "@/lib/contracts/authored";

/*
 * Persisted fingerprints: recorded before the key-sorting helper was shared.
 * A changed value here invalidates every stored anchor search or measure
 * confirmation, so these literals must never be updated to make a test pass.
 */
const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "shop",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "Orders.",
      supported: true,
      engine: "MergeTree",
      sortingKey: "id",
      columns: [
        column("id", "UInt64"),
        column("amount", "Float64"),
        column("status", "String"),
        column("org", "String"),
      ],
    },
    {
      name: "customers",
      comment: "",
      supported: true,
      engine: "ReplacingMergeTree",
      columns: [column("org", "String"), column("tier", "String")],
    },
  ],
};
const copy = (name: string) => ({ label: name, description: `The ${name}.` });
let contract = applyTool(
  "upsert_dataset",
  {
    name: "orders",
    table: "orders",
    description: "Every order.",
    dimensions: [
      { name: "status", column: "status", ...copy("status"), filterable: true, groupable: true },
      { name: "org", column: "org", ...copy("org"), filterable: true, groupable: true },
    ],
    measures: [
      { name: "revenue", aggregation: "sum", column: "amount", ...copy("revenue"), synonyms: [] },
    ],
    filters: [{ dimension: "status", operators: ["eq", "in"], ...copy("status") }],
  },
  EMPTY_CONTRACT,
  schema,
).contract;
contract = applyTool(
  "upsert_dataset",
  {
    name: "customers",
    table: "customers",
    description: "Every customer.",
    dimensions: [
      { name: "org", column: "org", ...copy("org"), filterable: true, groupable: true },
      { name: "tier", column: "tier", ...copy("tier"), filterable: true, groupable: true },
    ],
    measures: [],
    filters: [],
  },
  contract,
  schema,
).contract;
contract = applyTool(
  "upsert_measure",
  {
    dataset: "orders",
    name: "paid",
    aggregation: "sum",
    column: "amount",
    filters: [{ field: "status", operator: "eq", value: "paid" }],
    ...copy("paid"),
    synonyms: ["settled"],
  },
  contract,
  schema,
).contract;
contract = applyTool(
  "upsert_relationship",
  {
    dataset: "orders",
    name: "customer",
    kind: "belongsTo",
    target: "customers",
    from: "org",
    to: "org",
    queryable: true,
    user_confirmed: true,
  },
  contract,
  schema,
).contract;

describe("persisted fingerprints", () => {
  it("keep their recorded values", () => {
    const anchor = { metric: "revenue", value: "1200", period: "2026-10", source: "Finance" };
    expect({
      anchor: anchorFingerprint(contract, anchor, schema),
      anchorWithoutSchema: anchorFingerprint(contract, anchor),
      revenue: measureConfirmationFingerprint(contract, schema, "orders", "revenue"),
      paid: measureConfirmationFingerprint(contract, schema, "orders", "paid"),
      missing: measureConfirmationFingerprint(contract, schema, "orders", "nope"),
    }).toEqual({
      anchor: "30a24e84a326720a4668714c1ed57591c90d5c62eb5100919a31a668516a7037",
      anchorWithoutSchema: "8663b333368b74fb0aa3a1209a2b08569ccfb0b0452c0f49d37bcb3b664f5244",
      revenue: "0e1b99fdc6f407f3bd22f7ef67ad81477589e3ce95bb0ca94d1fa8d9fe645630",
      paid: "598ec1513d95d27a29f57b5805c8fce91e896a8e8a5a735063c29dc0a732561e",
      missing: null,
    });
  });

  it("keep a measure confirmation's fingerprint when the draft is read in the contract 3 shape", () => {
    // A contract 2 draft with a merge of `uniq` states: approximate, which the
    // contract 3 shape marks (`approximate: true`) and contract 2 can't say.
    const [orders, customers] = (contract as unknown as { datasets: Record<string, unknown>[] })
      .datasets;
    const v2 = {
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          ...orders,
          allowedFilters: undefined,
          filters:
            (orders as { allowedFilters?: unknown }).allowedFilters ??
            (orders as { filters?: unknown }).filters,
          measures: [
            ...((orders as { measures: unknown[] }).measures ?? []),
            {
              name: "visitors",
              aggregation: "merge",
              field: "org",
              stateFunction: "uniq",
              filters: [],
            },
          ],
        },
        {
          ...customers,
          allowedFilters: undefined,
          filters:
            (customers as { allowedFilters?: unknown }).allowedFilters ??
            (customers as { filters?: unknown }).filters,
        },
      ],
    } as never;
    const v3 = upgradeContract2To3(v2);
    expect(
      (v3.datasets[0]!.measures as readonly { name: string; approximate?: boolean }[]).find(
        (measure) => measure.name === "visitors",
      )?.approximate,
    ).toBe(true);
    for (const measure of ["visitors", "revenue"])
      expect(measureConfirmationFingerprint(v3, schema, "orders", measure)).toBe(
        measureConfirmationFingerprint(v2, schema, "orders", measure),
      );
  });
});
