import { describe, expect, it } from "vitest";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import type { AnyContract } from "@/lib/contracts";
import { withSchemaNotes } from "@/lib/mcp/schema-notes";
import { createAuthorizedDiscoveryExecutor, type McpCatalogPrincipal } from "./discovery";

/** Every filterable dimension of the fixtures' `orders`, declared filters included. */
const ALL_FILTERS = ["amount", "createdAt", "customerId", "shippedAt", "status", "tier"];

const MEMBER: McpCatalogPrincipal = { principal: { subject: "member", roles: [], scopes: [] } };
const endUser = (dimensions: readonly string[], measures: "*" | readonly string[] = "*") =>
  ({
    ...MEMBER,
    tenantId: "customer-42",
    endUser: { permission: { orders: { dimensions, measures } } },
  }) as McpCatalogPrincipal;

type Schema = {
  timeDimension: string | null;
  dimensions: { name: string }[];
  measures: {
    name: string;
    kind?: string;
    measure?: string;
    trailing?: unknown;
    interval?: unknown;
    cumulative?: true;
    toDate?: string;
    approximate?: true;
    requiresTimeRange?: true;
  }[];
  filters: { name: string; operators: string[] }[];
  segments?: { name: string; label?: string; description?: string }[];
  timeKeys?: string[];
  events?: { entity: string; event?: string };
};

async function schemaOf(
  deployment: AnyContract,
  principal: McpCatalogPrincipal = MEMBER,
  loadNotes: () => Promise<never> = () => Promise.reject(new Error("no notes")),
) {
  const discovery = createAuthorizedDiscoveryExecutor(
    { activationRevision: "a".repeat(64), releaseIdentity: "b".repeat(64), deployment },
    principal,
  );
  const executor = withSchemaNotes(discovery, {
    contract: deployment,
    audience: principal.endUser ? "end-user" : "member",
    loadNotes,
  });
  const result = await executor.callTool("get_dataset_schema", { dataset: "orders" });
  expect(result.isError).toBeFalsy();
  return result.structuredContent as Schema;
}

describe("what an external agent reads of either contract version", () => {
  it("describes a contract 3 dataset's segments, time measures, time keys and events", async () => {
    const schema = await schemaOf(CONTRACT_V3_FIXTURE);
    expect(schema.segments).toEqual([
      {
        name: "enterprise",
        label: "Enterprise",
        description: "Orders from enterprise-tier customers.",
      },
    ]);
    const measures = new Map(schema.measures.map((measure) => [measure.name, measure]));
    expect(measures.get("revenue7d")).toMatchObject({
      kind: "window",
      measure: "revenue",
      trailing: { amount: 7, unit: "day" },
      requiresTimeRange: true,
    });
    expect(measures.get("revenueRunningTotal")).toMatchObject({ kind: "window", cumulative: true });
    expect(measures.get("revenueMtd")).toMatchObject({ kind: "window", toDate: "month" });
    expect(measures.get("revenuePriorYear")).toMatchObject({
      kind: "shift",
      interval: { amount: 1, unit: "year" },
    });
    expect(measures.get("customers")).toMatchObject({ approximate: true });
    // The declared filters, read from `allowedFilters` (contract 3's name for
    // them), as Core listed them; then every other filterable dimension.
    expect(schema.filters.slice(0, 2).map((filter) => filter.name)).toEqual([
      "createdAt",
      "status",
    ]);
    expect(schema.filters.map((filter) => filter.name).sort()).toEqual(ALL_FILTERS);
    expect(schema.timeDimension).toBe("createdAt");
    expect(schema.timeKeys).toEqual(["createdAt", "shippedAt"]);
    expect(schema.events).toEqual({ entity: "customerId", event: "status" });
  });

  it("describes a contract 2 dataset without contract 3 features, events included", async () => {
    const schema = await schemaOf(CONTRACT_V2_FIXTURE);
    expect(schema.segments ?? []).toEqual([]);
    expect(schema.measures.some((measure) => measure.kind !== undefined)).toBe(false);
    expect(schema.filters.map((filter) => filter.name).sort()).toEqual(ALL_FILTERS);
    expect(schema).not.toHaveProperty("timeKeys");
    expect(schema.events).toEqual({ entity: "customerId", event: "status" });
  });

  it("hides a segment over a hidden dimension, as execution does", async () => {
    const shown = await schemaOf(
      CONTRACT_V3_FIXTURE,
      endUser(["tier", "status", "customerId", "createdAt", "shippedAt"]),
    );
    expect(shown.segments?.map((segment) => segment.name)).toEqual(["enterprise"]);
    const hidden = await schemaOf(
      CONTRACT_V3_FIXTURE,
      endUser(["status", "customerId", "createdAt", "shippedAt"]),
    );
    expect(hidden.segments ?? []).toEqual([]);
  });

  it("hides time measures and time keys when the time fields are hidden", async () => {
    // Not an event dataset: hiding an event dataset's time field fails closed (below).
    const orders = Object.fromEntries(
      Object.entries(CONTRACT_V3_FIXTURE.datasets[0]!).filter(([key]) => key !== "events"),
    );
    const deployment = { ...CONTRACT_V3_FIXTURE, datasets: [orders] } as unknown as AnyContract;
    // Without the time field, no window or shift measure can run.
    const schema = await schemaOf(deployment, endUser(["tier", "status", "customerId"]));
    expect(schema.measures.map((measure) => measure.name).sort()).toEqual([
      "customers",
      "paidRevenue",
      "revenue",
    ]);
    expect(schema).not.toHaveProperty("timeKeys");
  });

  it("hides a time measure whose base measure is hidden", async () => {
    const schema = await schemaOf(
      CONTRACT_V3_FIXTURE,
      endUser(
        ["tier", "status", "customerId", "createdAt", "shippedAt"],
        ["revenue7d", "customers"],
      ),
    );
    expect(schema.measures.map((measure) => measure.name)).toEqual(["customers"]);
  });

  it("lists one time key as none, and drops events whose entity is hidden", async () => {
    const schema = await schemaOf(
      CONTRACT_V3_FIXTURE,
      endUser(["customerId", "status", "createdAt"]),
    );
    // shippedAt is hidden, so the one visible time key is the time dimension alone.
    expect(schema).not.toHaveProperty("timeKeys");
    expect(schema.events).toEqual({ entity: "customerId", event: "status" });
    // Core's projection (datasets 0.36) drops `events` when it would name a
    // dimension it hid: closed, not leaked, and the caller still gets a catalog.
    const hidden = await schemaOf(CONTRACT_V3_FIXTURE, endUser(["status", "createdAt"]));
    expect(hidden).not.toHaveProperty("events");
    expect(JSON.stringify(hidden)).not.toContain("customerId");
  });
});
