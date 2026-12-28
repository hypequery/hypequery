import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { diffContracts } from "@/lib/semantic-draft/review/diff";
import {
  brokenFields,
  datasetsToScan,
  matchBreakingUsage,
  matchChangedUsage,
} from "./breaking-usage";
import type { UsageRow } from "../../request-logs/store";

/** Plain JSON fixtures, edited one change at a time. */
type Json = Record<string, ReturnType<typeof JSON.parse>>;

const dimension = (name: string, extra: Json = {}) => ({
  name,
  type: "string",
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
  ...extra,
});

function published(): Json {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        tenant: { kind: "not-required" },
        timeField: "createdAt",
        limits: { maxDimensions: 4 },
        endpoint: {
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
        dimensions: [dimension("status"), dimension("region"), dimension("channel")],
        measures: [
          { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
          { name: "orderCount", aggregation: "count", field: "id", filters: [] },
        ],
        filters: [{ name: "byChannel", field: "channel", operators: ["eq", "in"] }],
        relationships: [
          {
            name: "customer",
            kind: "belongsTo",
            target: "customers",
            from: "customerId",
            to: "id",
            queryable: true,
          },
        ],
      },
      {
        name: "customers",
        source: "customers",
        tenant: { kind: "not-required" },
        dimensions: [dimension("segment"), dimension("country")],
        measures: [{ name: "customerCount", aggregation: "count", field: "id", filters: [] }],
        filters: [],
        relationships: [],
      },
    ],
  };
}

const asContract = (value: Json) => value as unknown as ProtocolDeploymentContract;
const orders = (contract: Json) => contract.datasets[0];
const customers = (contract: Json) => contract.datasets[1];

const reference = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: reference(name),
  right: { kind: "literal", value },
});

let seen = 0;
function row(actorId: string, body: Json | null, extra: Partial<UsageRow> = {}): UsageRow {
  seen += 1;
  return {
    actorKind: "credential",
    actorId,
    actorLabel: `Key ${actorId}`,
    transport: "rest",
    datasetName: body?.dataset ?? "orders",
    requestBody: body ? { kind: "dataset", ...body } : null,
    requests: 3,
    lastSeenAt: new Date(Date.UTC(2026, 9, 17, 10, seen)),
    ...extra,
  };
}

function match(edit: (draft: Json) => void, rows: UsageRow[]) {
  const before = published();
  const after = published();
  edit(after);
  const diff = diffContracts(asContract(before), asContract(after));
  return matchBreakingUsage(diff, asContract(before), rows);
}

const callerFields = (result: ReturnType<typeof match>) =>
  Object.fromEntries(result.callers.map((caller) => [caller.label, caller.fields]));

describe("breaking field to caller matching", () => {
  it("names the keys that asked for a removed measure, and only those", () => {
    const result = match(
      (draft) => {
        orders(draft).measures = orders(draft).measures.slice(1);
      },
      [
        row("a", { dataset: "orders", measures: ["revenue"], dimensions: ["status"] }),
        row("b", { dataset: "orders", measures: ["orderCount"] }),
        row("c", {
          dataset: "orders",
          measures: ["orderCount"],
          orderBy: [{ field: "revenue", direction: "desc" }],
        }),
      ],
    );
    expect(result.fields.map((field) => field.label)).toEqual(["orders.revenue"]);
    expect(callerFields(result)).toEqual({
      "Key a": ["orders.revenue"],
      "Key c": ["orders.revenue"],
    });
  });

  it("splits a dimension switch-off by the use it removes", () => {
    const result = match(
      (draft) => {
        orders(draft).dimensions[0] = dimension("status", { filterable: false });
        orders(draft).dimensions[1] = dimension("region", { groupable: false });
      },
      [
        row("filters-status", { dataset: "orders", filters: [eq("status", "paid")] }),
        row("groups-status", { dataset: "orders", dimensions: ["status"] }),
        row("groups-region", { dataset: "orders", dimensions: ["region"] }),
        row("filters-region", {
          dataset: "orders",
          filters: [{ kind: "logical", operator: "not", operand: eq("region", "eu") }],
        }),
      ],
    );
    expect(callerFields(result)).toEqual({
      "Key filters-status": ["orders.status"],
      "Key groups-region": ["orders.region"],
    });
  });

  it("resolves relationship paths to the joined dataset's fields", () => {
    const result = match(
      (draft) => {
        customers(draft).dimensions = [dimension("country")];
      },
      [
        row(
          "ada",
          { dataset: "orders", dimensions: ["customer.segment"] },
          { actorKind: "session", actorLabel: "MCP · Ada", transport: "mcp" },
        ),
        row("direct", { dataset: "customers", filters: [eq("segment", "smb")] }),
        row("country", { dataset: "orders", dimensions: ["customer.country"] }),
      ],
    );
    expect(result.callers).toMatchObject([
      { label: "Key direct", actorKind: "credential", fields: ["customers.segment"] },
      {
        label: "MCP · Ada",
        actorKind: "session",
        transports: ["mcp"],
        fields: ["customers.segment"],
      },
    ]);
  });

  it("matches a removed relationship and a removed filter allow-list entry", () => {
    const result = match(
      (draft) => {
        orders(draft).relationships = [];
        orders(draft).filters = [];
      },
      [
        row("joins", { dataset: "orders", measures: ["customer.customerCount"] }),
        row("filters", { dataset: "orders", filters: [eq("channel", "web")] }),
        row("neither", { dataset: "orders", dimensions: ["channel"] }),
      ],
    );
    expect(callerFields(result)).toEqual({
      "Key joins": ["orders.customer"],
      "Key filters": ["orders.byChannel"],
    });
  });

  it("only flags requests over a tightened limit or using a removed time field", () => {
    const result = match(
      (draft) => {
        orders(draft).limits = { maxDimensions: 2 };
        delete orders(draft).timeField;
      },
      [
        row("wide", { dataset: "orders", dimensions: ["status", "region", "channel"] }),
        row("narrow", { dataset: "orders", dimensions: ["status"] }),
        row("monthly", { dataset: "orders", measures: ["revenue"], by: "month" }),
        row("unretained", null),
      ],
    );
    expect(callerFields(result)).toEqual({
      "Key wide": ["orders"],
      "Key monthly": ["orders"],
    });
  });

  it("flags every request to a removed dataset, even without a retained query", () => {
    const result = match(
      (draft) => {
        draft.datasets = [orders(draft)];
        orders(draft).relationships = [];
      },
      [
        row("unretained", null, { datasetName: "customers" }),
        row("orders-only", { dataset: "orders" }),
      ],
    );
    expect(callerFields(result)).toEqual({ "Key unretained": ["customers"] });
  });

  it("flags a moved REST path for REST callers but not MCP clients", () => {
    const result = match(
      (draft) => {
        orders(draft).endpoint.path = "/api/analytics/datasets/sales/query";
      },
      [
        row("rest", { dataset: "orders", measures: ["revenue"] }),
        row("mcp", { dataset: "orders", measures: ["revenue"] }, { transport: "mcp" }),
      ],
    );
    expect(callerFields(result)).toEqual({ "Key rest": ["orders"] });
  });

  it("merges one caller's query shapes and orders callers by last use", () => {
    const result = match(
      (draft) => {
        orders(draft).measures = [];
      },
      [
        row("a", { dataset: "orders", measures: ["revenue"] }),
        row("b", { dataset: "orders", measures: ["orderCount"] }),
        row("a", { dataset: "orders", measures: ["orderCount"] }, { transport: "mcp" }),
      ],
    );
    expect(result.callers).toMatchObject([
      {
        label: "Key a",
        transports: ["mcp", "rest"],
        requests: 6,
        fields: ["orders.revenue", "orders.orderCount"],
      },
      { label: "Key b", requests: 3, fields: ["orders.orderCount"] },
    ]);
  });

  it("reports nothing for additions and non-breaking edits", () => {
    const result = match(
      (draft) => {
        orders(draft).dimensions.push(dimension("currency"));
        orders(draft).measures[0].label = "Revenue";
      },
      [row("a", { dataset: "orders", measures: ["revenue"], dimensions: ["status"] })],
    );
    expect(result).toEqual({ fields: [], callers: [] });
  });
});

describe("datasets to scan", () => {
  it("includes datasets that join into a changed one", () => {
    const before = published();
    const after = published();
    customers(after).dimensions = [];
    const diff = diffContracts(asContract(before), asContract(after));
    expect(brokenFields(diff).map((field) => field.label)).toEqual([
      "customers.segment",
      "customers.country",
    ]);
    expect(datasetsToScan(diff, asContract(before))).toEqual(["customers", "orders"]);
  });
});

// The count includes every modified/removed item, including non-breaking semantic changes.

describe("consumer-impact counts", () => {
  function changed(edit: (draft: Json) => void, rows: UsageRow[]) {
    const before = published(),
      after = published();
    edit(after);
    return matchChangedUsage(
      diffContracts(asContract(before), asContract(after)),
      asContract(before),
      rows,
    );
  }
  it("counts a request once in the total and once for each changed field it used", () => {
    const result = changed(
      (draft) => {
        orders(draft).measures[0].field = "netAmount";
        orders(draft).dimensions[0].source.column = "newStatus";
      },
      [
        row(
          "a",
          { dataset: "orders", measures: ["revenue"], dimensions: ["status"] },
          { requests: 5 },
        ),
        row("a", { dataset: "orders", measures: ["revenue"] }, { requests: 2, transport: "mcp" }),
        row("b", { dataset: "orders", measures: ["orderCount"] }, { requests: 7 }),
      ],
    );
    expect(result.requests).toBe(7);
    expect(result.analyzedRequests).toBe(14);
    expect(result.callers).toHaveLength(1);
    expect(result.callers[0]).toMatchObject({ requests: 7, transports: ["mcp", "rest"] });
    expect(result.fields.find((field) => field.label === "orders.revenue")).toMatchObject({
      requests: 7,
      callers: 1,
    });
    expect(result.fields.find((field) => field.label === "orders.status")).toMatchObject({
      requests: 5,
      callers: 1,
    });
  });
  it("counts time-bucketed requests as uses of the dataset's time dimension", () => {
    const withTime = () => {
      const model = published();
      orders(model).dimensions.push(dimension("createdAt", { type: "timestamp" }));
      return model;
    };
    const before = withTime(),
      after = withTime();
    orders(after).dimensions.at(-1).source.column = "placed_at";
    const result = matchChangedUsage(
      diffContracts(asContract(before), asContract(after)),
      asContract(before),
      [
        row("daily", { dataset: "orders", measures: ["revenue"], by: "day" }),
        row("ungrouped", { dataset: "orders", measures: ["revenue"] }),
      ],
    );
    expect(result.fields.find((field) => field.label === "orders.createdAt")).toMatchObject({
      requests: 3,
      callers: 1,
    });
    expect(result.callers.map((caller) => caller.label)).toEqual(["Key daily"]);
  });
  it("follows derived dependencies, fixed filter names and omitted base-measure selection", () => {
    const before = published();
    orders(before).measures[0].filters = [eq("byChannel", "retail")];
    orders(before).measures.push({
      kind: "derived",
      name: "margin",
      uses: [{ alias: "r", measure: "revenue" }],
      expression: reference("r"),
    });
    const after = structuredClone(before);
    orders(after).measures[0].field = "newAmount";
    orders(after).filters[0].operators = ["eq"];
    const result = matchChangedUsage(
      diffContracts(asContract(before), asContract(after)),
      asContract(before),
      [
        row("derived", { dataset: "orders", measures: ["margin"] }, { requests: 2 }),
        row("default", { dataset: "orders" }, { requests: 3 }),
        row("none", { dataset: "orders", measures: [] }, { requests: 11 }),
      ],
    );
    expect(result.requests).toBe(5);
    expect(result.fields.find((field) => field.label === "orders.revenue")?.requests).toBe(5);
    expect(result.fields.find((field) => field.label === "orders.byChannel")?.requests).toBe(5);
  });
  it.each([
    ["a nested measure's grain", { kind: "nested", grain: ["status"], then: "max" }, "status"],
    [
      "a nested measure's time grain",
      { kind: "nested", grain: [], timeGrain: "day", then: "max" },
      "createdAt",
    ],
  ])("counts %s as used by a request that names only the measure", (_, extra, field) => {
    const before = published();
    if (!orders(before).dimensions.some((item: Json) => item.name === field))
      orders(before).dimensions.push(dimension(field));
    // Added after the diff: the pinned protocol may not know these measures.
    const after = structuredClone(before);
    orders(after).dimensions.find((item: Json) => item.name === field).source.column = "moved";
    const diff = diffContracts(asContract(before), asContract(after));
    orders(before).measures.push({ name: "peak", measure: "revenue", ...extra });
    const result = matchChangedUsage(diff, asContract(before), [
      row("peak", { dataset: "orders", measures: ["peak"] }, { requests: 2 }),
      row("plain", { dataset: "orders", measures: ["revenue"] }, { requests: 5 }),
    ]);
    expect(result.fields.find((item) => item.label === `orders.${field}`)?.requests).toBe(2);
  });
  it.each([
    ["kept", { keep: ["status"] }],
    ["dropped", { exclude: ["status"] }],
  ])("counts a total's %s dimension only for a request that groups by it", (_, extra) => {
    const before = published();
    if (!orders(before).dimensions.some((item: Json) => item.name === "status"))
      orders(before).dimensions.push(dimension("status"));
    const after = structuredClone(before);
    orders(after).dimensions.find((item: Json) => item.name === "status").source.column = "moved";
    const diff = diffContracts(asContract(before), asContract(after));
    orders(before).measures.push({ kind: "total", name: "all", measure: "revenue", ...extra });
    const result = matchChangedUsage(diff, asContract(before), [
      row("total", { dataset: "orders", measures: ["all"] }, { requests: 2 }),
      row(
        "grouped",
        { dataset: "orders", measures: ["all"], dimensions: ["status"] },
        { requests: 5 },
      ),
    ]);
    expect(result.fields.find((item) => item.label === "orders.status")?.requests).toBe(5);
  });
  it("resolves relationship fields and preserves callers sharing a display label", () => {
    const result = changed(
      (draft) => {
        customers(draft).dimensions[0].source.column = "newSegment";
      },
      [
        row(
          "one",
          { dataset: "orders", measures: [], dimensions: ["customer.segment"] },
          { requests: 4, actorLabel: "Same" },
        ),
        row(
          "two",
          { dataset: "customers", measures: [], dimensions: ["segment"] },
          { requests: 2, actorLabel: "Same" },
        ),
      ],
    );
    expect(result.requests).toBe(6);
    expect(result.callers).toHaveLength(2);
    expect(result.fields[0]).toMatchObject({ requests: 6, callers: 2 });
  });
  it("never reports missing query bodies as proof of unused fields", () => {
    const result = changed(
      (draft) => {
        orders(draft).measures = [];
      },
      [row("unknown", null, { requests: 9 })],
    );
    expect(result.unknownRequests).toBe(9);
    expect(result.requests).toBe(0);
    expect(result.fields.every((field) => field.requests === 0)).toBe(true);
    const dataset = changed(
      (draft) => {
        draft.datasets = [customers(draft)];
      },
      [row("unknown", null, { requests: 9 })],
    );
    expect(dataset.requests).toBe(9);
  });
  it("ignores literal objects that resemble references, and counts aggregate argument fields", () => {
    const literal = { kind: "literal", value: { kind: "reference", name: "status" } };
    const result = changed(
      (draft) => {
        orders(draft).dimensions[0].source.column = "newStatus";
      },
      [
        row("literal", {
          dataset: "orders",
          measures: [],
          filters: [
            { kind: "comparison", operator: "eq", left: reference("channel"), right: literal },
          ],
        }),
        row("arg", {
          dataset: "orders",
          measures: [],
          filters: [
            { kind: "aggregate", aggregation: "argMax", field: "channel", argField: "status" },
          ],
        }),
      ],
    );
    expect(result.callers.map((caller) => caller.actorId)).toEqual(["arg"]);
  });
  it("does not mutate its contracts, grouped rows or diff and excludes new items", () => {
    const before = published(),
      after = published();
    orders(after).measures.push({ name: "new", aggregation: "count", field: "id", filters: [] });
    const diff = diffContracts(asContract(before), asContract(after));
    const rows = [row("a", { dataset: "orders", measures: ["revenue"] })];
    const snapshot = JSON.stringify([before, diff, rows]);
    const result = matchChangedUsage(diff, asContract(before), rows);
    expect(result.fields).toEqual([]);
    expect(JSON.stringify([before, diff, rows])).toBe(snapshot);
  });
  it("scans non-breaking changes only when requested", () => {
    const before = published(),
      after = published();
    customers(after).dimensions[0].label = "New label";
    const diff = diffContracts(asContract(before), asContract(after));
    expect(datasetsToScan(diff, asContract(before))).toEqual([]);
    expect(datasetsToScan(diff, asContract(before), true)).toEqual(["customers", "orders"]);
  });
});

it("keeps measure and dimension namespaces distinct and follows filter aliases to their dimensions", () => {
  const before = published();
  orders(before).dimensions.push(dimension("revenue"));
  const after = structuredClone(before);
  orders(after).measures[0].field = "newAmount";
  orders(after).dimensions.find((item: Json) => item.name === "channel").source.column =
    "newChannel";
  const result = matchChangedUsage(
    diffContracts(asContract(before), asContract(after)),
    asContract(before),
    [
      row("dimension-only", {
        dataset: "orders",
        measures: [],
        dimensions: ["revenue"],
        orderBy: [{ field: "revenue", direction: "asc" }],
      }),
      row(
        "filter",
        { dataset: "orders", measures: [], filters: [eq("byChannel", "retail")] },
        { requests: 4 },
      ),
    ],
  );
  expect(result.fields.find((field) => field.label === "orders.revenue")?.requests).toBe(0);
  expect(result.fields.find((field) => field.label === "orders.channel")?.requests).toBe(4);
});

it("matches a filter's qualified field only when the query reaches the filter's dataset", () => {
  const before = published();
  orders(before).filters.push({ name: "bySegment", field: "customer.segment", operators: ["eq"] });
  const after = structuredClone(before);
  orders(after).filters[1].label = "Customer segment";
  const result = matchChangedUsage(
    diffContracts(asContract(before), asContract(after)),
    asContract(before),
    [
      row(
        "related",
        { dataset: "orders", measures: [], filters: [eq("customer.segment", "retail")] },
        { requests: 4 },
      ),
      row(
        "unrelated",
        { dataset: "customers", measures: [], filters: [eq("segment", "retail")] },
        { requests: 9 },
      ),
    ],
  );
  expect(result.fields[0]).toMatchObject({ requests: 4, callers: 1 });
  expect(result.callers.map((caller) => caller.actorId)).toEqual(["related"]);
});

it("names and lists callers the same way for breaking and changed usage", () => {
  const before = published();
  const after = published();
  // Removed in contract order: revenue before orderCount.
  orders(after).measures = [];
  const diff = diffContracts(asContract(before), asContract(after));
  const rows = [
    row("key", { dataset: "orders", measures: ["orderCount", "revenue"] }, { actorLabel: null }),
    row(
      "member",
      { dataset: "orders", measures: ["orderCount", "revenue"] },
      { actorKind: "session", actorLabel: null, transport: "mcp" },
    ),
  ];
  for (const result of [
    matchBreakingUsage(diff, asContract(before), rows),
    matchChangedUsage(diff, asContract(before), rows),
  ]) {
    expect(
      result.callers.map(({ actorId, label, fields }) => ({ actorId, label, fields })),
    ).toEqual([
      { actorId: "member", label: "MCP client", fields: ["orders.revenue", "orders.orderCount"] },
      { actorId: "key", label: "API key", fields: ["orders.revenue", "orders.orderCount"] },
    ]);
  }
});
