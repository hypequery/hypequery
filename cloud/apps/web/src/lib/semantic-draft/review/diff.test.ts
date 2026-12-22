import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import { diffContracts } from "./diff";

/** Fixtures are plain JSON, edited freely to make one change at a time. */
type Json = Record<string, ReturnType<typeof JSON.parse>>;

const reference = (name: string) => ({ kind: "reference", name });

function base(): Json {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        description: "Every paid order.",
        source: "orders",
        tenant: { kind: "not-required" },
        timeField: "createdAt",
        defaults: { dimensions: ["status"], timeGrain: "month" },
        limits: { maxResultSize: 1000 },
        endpoint: {
          access: { kind: "authenticated", roles: ["analyst", "admin"], scopes: [] },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
            label: "Status",
            synonyms: ["state", "stage"],
          },
          {
            name: "createdAt",
            type: "timestamp",
            source: { kind: "column", column: "created_at" },
            filterable: true,
            groupable: false,
          },
        ],
        measures: [
          { name: "revenue", aggregation: "sum", field: "amount", filters: [], label: "Revenue" },
          { name: "orderCount", aggregation: "count", field: "id", filters: [] },
          {
            kind: "derived",
            name: "averageOrder",
            uses: [
              { alias: "total", measure: "revenue" },
              { alias: "count", measure: "orderCount" },
            ],
            expression: {
              kind: "binary",
              operator: "divide",
              left: reference("total"),
              right: reference("count"),
            },
          },
        ],
        filters: [{ name: "status", field: "status", operators: ["eq", "in"] }],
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
        dimensions: [],
        measures: [{ name: "customerCount", aggregation: "count", field: "id", filters: [] }],
        filters: [],
        relationships: [],
      },
    ],
  };
}

/** The diff from the base contract to a copy with one edit applied. */
function diffAfter(edit: (orders: Json, contract: Json) => void) {
  const after = base();
  edit(after.datasets[0], after);
  return diffContracts(
    base() as unknown as ProtocolDeploymentContract,
    after as unknown as ProtocolDeploymentContract,
  );
}

const only = (edit: (orders: Json, contract: Json) => void) => {
  const { changes } = diffAfter(edit);
  expect(changes).toHaveLength(1);
  return changes[0]!;
};

const measure = (orders: Json, name: string) =>
  orders.measures.find((item: Json) => item.name === name);

describe("no change", () => {
  it("finds nothing between identical contracts", () => {
    expect(diffAfter(() => {})).toEqual({
      changes: [],
      breaking: false,
      widensAccess: false,
      summary: { added: 0, modified: 0, removed: 0, breaking: 0, widensAccess: 0 },
    });
  });

  it("ignores reordering of datasets, items, synonyms, operators and roles", () => {
    const diff = diffAfter((orders, contract) => {
      contract.datasets.reverse();
      orders.measures.reverse();
      orders.dimensions[0].synonyms.reverse();
      orders.filters[0].operators.reverse();
      orders.endpoint.access.roles.reverse();
    });
    expect(diff.changes).toEqual([]);
  });

  it("ignores key order inside values", () => {
    const diff = diffAfter((orders) => {
      orders.dimensions[0].source = { column: "status", kind: "column" };
    });
    expect(diff.changes).toEqual([]);
  });
});

describe("additions", () => {
  it.each([
    [
      "dimension",
      (o: Json) => o.dimensions.push({ ...o.dimensions[0], name: "region" }),
      "$.datasets[0].dimensions[2]",
    ],
    [
      "measure",
      (o: Json) => o.measures.push({ ...o.measures[1], name: "refunds" }),
      "$.datasets[0].measures[3]",
    ],
    [
      "filter",
      (o: Json) => o.filters.push({ name: "region", field: "region", operators: ["eq"] }),
      "$.datasets[0].allowedFilters[1]",
    ],
    [
      "relationship",
      (o: Json) =>
        o.relationships.push({ ...o.relationships[0], name: "seller", target: "sellers" }),
      "$.datasets[0].relationships[1]",
    ],
  ])("reports an added %s at its new path, not breaking", (item, edit, path) => {
    expect(only(edit)).toMatchObject({
      change: "added",
      item,
      dataset: "orders",
      path,
      breaking: false,
    });
  });

  it("reports an added dataset", () => {
    const change = only((_, contract) =>
      contract.datasets.push({ ...contract.datasets[1], name: "sellers", source: "sellers" }),
    );
    expect(change).toMatchObject({
      change: "added",
      item: "dataset",
      dataset: "sellers",
      name: "sellers",
      path: "$.datasets[2]",
      breaking: false,
    });
  });
});

describe("removals", () => {
  it.each([
    [
      "dimension",
      (o: Json) => o.dimensions.splice(0, 1),
      "status",
      "$.datasets[0].dimensions[0]",
      /group or filter by it/,
    ],
    [
      "measure",
      (o: Json) => o.measures.splice(0, 1),
      "revenue",
      "$.datasets[0].measures[0]",
      /ask for it fail/,
    ],
    [
      "filter",
      (o: Json) => o.filters.splice(0, 1),
      "status",
      "$.datasets[0].allowedFilters[0]",
      /use it fail/,
    ],
    [
      "relationship",
      (o: Json) => o.relationships.splice(0, 1),
      "customer",
      "$.datasets[0].relationships[0]",
      /reached through it/,
    ],
  ])("reports a removed %s as breaking, at its old path", (item, edit, name, path, reason) => {
    const change = only(edit);
    expect(change).toMatchObject({ change: "removed", item, name, path, breaking: true });
    expect(change.reasons[0]).toMatch(reason);
  });

  it("reports a removed dataset as breaking", () => {
    const change = only((_, contract) => contract.datasets.splice(1, 1));
    expect(change).toMatchObject({
      change: "removed",
      item: "dataset",
      name: "customers",
      breaking: true,
    });
  });

  it("shows a rename as a removal plus an addition", () => {
    const { changes } = diffAfter((o) => (measure(o, "orderCount").name = "orders"));
    expect(changes.map((change) => [change.change, change.name])).toEqual([
      ["added", "orders"],
      ["removed", "orderCount"],
    ]);
  });
});

/** One field change on one item: [description, edit, item, field, breaking, reason]. */
const fieldCases: [
  string,
  (orders: Json, contract: Json) => void,
  string,
  string,
  boolean,
  RegExp?,
][] = [
  // Measures
  [
    "a changed aggregation",
    (o) => (o.measures[0].aggregation = "avg"),
    "measure",
    "aggregation",
    true,
    /from sum to avg/,
  ],
  [
    "a changed measure column",
    (o) => (o.measures[0].field = "net_amount"),
    "measure",
    "field",
    false,
  ],
  [
    "added measure filters",
    (o) => (o.measures[0].filters = [{ kind: "literal", value: true }]),
    "measure",
    "filters",
    false,
  ],
  [
    "a changed formula",
    (o) => (measure(o, "averageOrder").expression.operator = "multiply"),
    "measure",
    "expression",
    false,
  ],
  ["a changed label", (o) => (o.measures[0].label = "Gross revenue"), "measure", "label", false],
  [
    "a new description",
    (o) => (o.measures[0].description = "All paid orders."),
    "measure",
    "description",
    false,
  ],
  // Dimensions
  [
    "a changed dimension type",
    (o) => (o.dimensions[0].type = "number"),
    "dimension",
    "type",
    true,
    /from string to number/,
  ],
  [
    "a dimension that stops being filterable",
    (o) => (o.dimensions[0].filterable = false),
    "dimension",
    "filterable",
    true,
    /filtered on/,
  ],
  [
    "a dimension that stops being groupable",
    (o) => (o.dimensions[0].groupable = false),
    "dimension",
    "groupable",
    true,
    /grouped by/,
  ],
  [
    "a dimension that becomes groupable",
    (o) => (o.dimensions[1].groupable = true),
    "dimension",
    "groupable",
    false,
  ],
  [
    "a changed dimension column",
    (o) => (o.dimensions[0].source = { kind: "column", column: "state" }),
    "dimension",
    "source",
    false,
  ],
  [
    "changed synonyms",
    (o) => o.dimensions[0].synonyms.push("phase"),
    "dimension",
    "synonyms",
    false,
  ],
  // Filters
  [
    "a removed operator",
    (o) => (o.filters[0].operators = ["eq"]),
    "filter",
    "operators",
    true,
    /Operator in/,
  ],
  ["an added operator", (o) => o.filters[0].operators.push("neq"), "filter", "operators", false],
  ["a changed filter field", (o) => (o.filters[0].field = "state"), "filter", "field", false],
  // Relationships
  [
    "a changed cardinality",
    (o) => (o.relationships[0].kind = "hasOne"),
    "relationship",
    "kind",
    true,
    /from belongsTo to hasOne/,
  ],
  [
    "a changed target",
    (o) => (o.relationships[0].target = "accounts"),
    "relationship",
    "target",
    true,
    /joins accounts instead of customers/,
  ],
  [
    "a relationship that stops being queryable",
    (o) => (o.relationships[0].queryable = false),
    "relationship",
    "queryable",
    true,
    /no longer be queried/,
  ],
  [
    "a changed join key",
    (o) => (o.relationships[0].from = "buyerId"),
    "relationship",
    "from",
    false,
  ],
  // Dataset: tenant, time, access
  [
    "a tenant that becomes required",
    (o) => (o.tenant = { kind: "required", field: "orgId" }),
    "dataset",
    "tenant",
    true,
    /now need a tenant/,
  ],
  [
    "a time field that is removed",
    (o) => delete o.timeField,
    "dataset",
    "timeField",
    true,
    /grouped by time fail/,
  ],
  ["a time field that changes", (o) => (o.timeField = "status"), "dataset", "timeField", false],
  [
    "a role list that is cleared",
    (o) => (o.endpoint.access = { kind: "authenticated", roles: [], scopes: [] }),
    "dataset",
    "endpoint.access",
    false,
  ],
  [
    "a role callers now need",
    (o) => o.endpoint.access.roles.push("finance"),
    "dataset",
    "endpoint.access",
    true,
    /need role finance/,
  ],
  [
    "a scope callers now need",
    (o) => o.endpoint.access.scopes.push("read:orders"),
    "dataset",
    "endpoint.access",
    true,
    /need scope read:orders/,
  ],
  [
    "a role callers no longer need",
    (o) => o.endpoint.access.roles.pop(),
    "dataset",
    "endpoint.access",
    false,
  ],
  [
    "an endpoint that now requires a tenant",
    (o) => (o.endpoint.tenant = { kind: "required", mode: "manual" }),
    "dataset",
    "endpoint.tenant",
    true,
    /requires a tenant/,
  ],
  [
    "a moved REST path",
    (o) => (o.endpoint.path = "/api/orders"),
    "dataset",
    "endpoint.path",
    true,
    /REST path moves/,
  ],
  [
    "a removed REST path",
    (o) => delete o.endpoint.path,
    "dataset",
    "endpoint.path",
    true,
    /REST path \/api\/analytics\/datasets\/orders\/query is removed/,
  ],
  // Dataset: limits and the rest
  [
    "a lowered limit",
    (o) => (o.limits.maxResultSize = 500),
    "dataset",
    "limits.maxResultSize",
    true,
    /drops from 1000 to 500/,
  ],
  [
    "a new limit",
    (o) => (o.limits.maxMeasures = 5),
    "dataset",
    "limits.maxMeasures",
    true,
    /limit of 5 now applies/,
  ],
  [
    "a raised limit",
    (o) => (o.limits.maxResultSize = 5000),
    "dataset",
    "limits.maxResultSize",
    false,
  ],
  [
    "a removed limit",
    (o) => delete o.limits.maxResultSize,
    "dataset",
    "limits.maxResultSize",
    false,
  ],
  [
    "a lowered row cap",
    (o) => (o.endpoint.maxLimit = 100),
    "dataset",
    "endpoint.maxLimit",
    true,
    /row limit of 100/,
  ],
  [
    "changed defaults",
    (o) => (o.defaults.timeGrain = "week"),
    "dataset",
    "defaults.timeGrain",
    false,
  ],
  ["a changed source table", (o) => (o.source = "orders_v2"), "dataset", "source", false],
  ["a changed description", (o) => (o.description = "Orders."), "dataset", "description", false],
];

describe("field changes", () => {
  it.each(fieldCases)("reports %s", (_, edit, item, field, breaking, reason) => {
    const change = only(edit);
    expect(change).toMatchObject({ change: "modified", item, dataset: "orders", breaking });
    expect(change.fields).toHaveLength(1);
    expect(change.fields[0]).toMatchObject({ field, breaking });
    if (reason) {
      expect(change.fields[0]!.reason).toMatch(reason);
      expect(change.reasons).toEqual([change.fields[0]!.reason]);
    } else {
      expect(change.fields[0]!.reason).toBeUndefined();
      expect(change.reasons).toEqual([]);
    }
  });

  it("does not count opening a dataset to the public as breaking", () => {
    expect(only((o) => (o.endpoint.access = { kind: "public" })).breaking).toBe(false);
  });

  it("counts closing a public dataset as breaking", () => {
    const open = base();
    open.datasets[0].endpoint.access = { kind: "public" };
    const { changes } = diffContracts(
      open as unknown as ProtocolDeploymentContract,
      base() as unknown as ProtocolDeploymentContract,
    );
    expect(changes[0]!.reasons).toEqual([
      "The dataset is no longer public; unauthenticated callers are refused.",
    ]);
  });

  it("carries before and after values", () => {
    expect(only((o) => (o.measures[0].aggregation = "avg")).fields[0]).toEqual({
      field: "aggregation",
      before: "sum",
      after: "avg",
      breaking: true,
      reason: "Its aggregation changes from sum to avg, so its values mean something else.",
    });
  });

  it("reports a base measure turned derived once, by kind", () => {
    const change = only((o) => {
      o.measures[1] = {
        kind: "derived",
        name: "orderCount",
        uses: [{ alias: "r", measure: "revenue" }],
        expression: {
          kind: "binary",
          operator: "divide",
          left: reference("r"),
          right: { kind: "literal", value: 2 },
        },
      };
    });
    expect(change.breaking).toBe(true);
    expect(change.reasons).toEqual([
      "It changes between a base and a derived measure, so its values mean something else.",
    ]);
  });

  it("groups several field changes on one item", () => {
    const change = only((o) => {
      o.measures[0].aggregation = "max";
      o.measures[0].label = "Largest order";
    });
    expect(change.fields.map((field) => [field.field, field.breaking])).toEqual([
      ["aggregation", true],
      ["label", false],
    ]);
    expect(change.breaking).toBe(true);
  });
});

/** The diff between two edited copies of the base contract. */
function diffBetween(before: (orders: Json) => void, after: (orders: Json) => void) {
  const [left, right] = [base(), base()];
  before(left.datasets[0]);
  after(right.datasets[0]);
  return diffContracts(
    left as unknown as ProtocolDeploymentContract,
    right as unknown as ProtocolDeploymentContract,
  );
}

describe("access widening", () => {
  const tenantRequired = (o: Json) => {
    o.tenant = { kind: "required", field: "orgId" };
    o.endpoint.tenant = { kind: "required", mode: "auto-inject", column: "org_id" };
  };

  it("flags dropping the tenant requirement, without calling it breaking", () => {
    const diff = diffBetween(tenantRequired, () => {});
    const change = diff.changes[0]!;
    expect(change).toMatchObject({ item: "dataset", breaking: false, widensAccess: true });
    expect(change.accessNotes).toEqual([
      "Rows are no longer filtered by tenant, so every credential can read every tenant's rows.",
      "The endpoint no longer requires a tenant, so callers can read rows across tenants.",
    ]);
    expect(change.fields.find((field) => field.field === "tenant")).toMatchObject({
      breaking: false,
      widensAccess: expect.stringMatching(/every tenant's rows/),
    });
    expect(diff.widensAccess).toBe(true);
    expect(diff.summary.widensAccess).toBe(1);
  });

  it("flags roles and scopes callers no longer need", () => {
    const change = diffBetween(
      (o) => o.endpoint.access.scopes.push("read:orders"),
      (o) => o.endpoint.access.roles.pop(),
    ).changes[0]!;
    expect(change.breaking).toBe(false);
    expect(change.accessNotes).toEqual(["Callers no longer need role admin or scope read:orders."]);
  });

  it("flags an authenticated dataset made public", () => {
    const change = only((o) => (o.endpoint.access = { kind: "public" }));
    expect(change.accessNotes).toEqual([
      "Role and scope checks no longer apply, so any credential for the project can read it.",
    ]);
  });

  it("does not flag changes that narrow access", () => {
    const diff = diffBetween(
      () => {},
      (o) => {
        tenantRequired(o);
        o.endpoint.access.roles.push("finance");
      },
    );
    expect(diff.breaking).toBe(true);
    expect(diff.widensAccess).toBe(false);
    expect(diff.changes[0]!.accessNotes).toEqual([]);
  });
});

describe("summary", () => {
  it("counts changes and orders them by the new contract, removals last", () => {
    const diff = diffAfter((orders, contract) => {
      orders.measures[0].label = "Gross revenue";
      orders.filters.splice(0, 1);
      contract.datasets[1].measures.push({
        name: "churned",
        aggregation: "count",
        field: "id",
        filters: [],
      });
      contract.datasets.splice(0, 0, {
        ...contract.datasets[1],
        name: "sellers",
        source: "sellers",
      });
    });
    expect(
      diff.changes.map(
        (change) => `${change.change} ${change.item} ${change.dataset}.${change.name}`,
      ),
    ).toEqual([
      "added dataset sellers.sellers",
      "modified measure orders.revenue",
      "removed filter orders.status",
      "added measure customers.churned",
    ]);
    expect(diff.summary).toEqual({
      added: 2,
      modified: 1,
      removed: 1,
      breaking: 1,
      widensAccess: 0,
    });
    expect(diff.breaking).toBe(true);
  });

  it("points paths at the new contract after a reorder", () => {
    const change = only((orders, contract) => {
      contract.datasets.reverse();
      orders.measures[0].label = "Gross revenue";
    });
    expect(change.path).toBe("$.datasets[1].measures[0]");
  });
});

describe("endpoint removal", () => {
  it.each([true, false])("marks unpublishing as breaking with explicit path %s", (explicitPath) => {
    const before = base();
    if (!explicitPath) delete before.datasets[0].endpoint.path;
    const after = structuredClone(before);
    delete after.datasets[0].endpoint;
    const result = diffContracts(
      before as unknown as ProtocolDeploymentContract,
      after as unknown as ProtocolDeploymentContract,
    );
    expect(result.breaking).toBe(true);
    expect(result.changes[0]!.fields).toEqual([
      {
        field: "endpoint",
        before: before.datasets[0].endpoint,
        after: undefined,
        breaking: true,
        reason: "The dataset is no longer published; requests to it fail.",
      },
    ]);
  });

  it("does not report unpublishing a tenant-protected endpoint as widening access", () => {
    const before = base();
    before.datasets[0].endpoint.tenant = {
      kind: "required",
      mode: "auto-inject",
      column: "org_id",
    };
    const after = structuredClone(before);
    delete after.datasets[0].endpoint;
    const result = diffContracts(
      before as unknown as ProtocolDeploymentContract,
      after as unknown as ProtocolDeploymentContract,
    );
    expect(result.breaking).toBe(true);
    expect(result.widensAccess).toBe(false);
    expect(result.changes[0]!.reasons).toHaveLength(1);
  });
});

describe("removed-field paths", () => {
  it.each(["measures", "dimensions", "filters", "relationships"])(
    "uses the old dataset and %s positions after reordering",
    (collection) => {
      const before = base();
      const after = structuredClone(before);
      const name = after.datasets[0][collection][0].name;
      after.datasets[0][collection].splice(0, 1);
      after.datasets.reverse();
      const result = diffContracts(
        before as unknown as ProtocolDeploymentContract,
        after as unknown as ProtocolDeploymentContract,
      );
      const removed = result.changes.find(
        (change) => change.change === "removed" && change.name === name,
      );
      // Compared in the contract 3 shape drafts use.
      const key = collection === "filters" ? "allowedFilters" : collection;
      expect(removed?.path).toBe(`$.datasets[0].${key}[0]`);
      expect(removed?.breaking).toBe(true);
    },
  );
});
