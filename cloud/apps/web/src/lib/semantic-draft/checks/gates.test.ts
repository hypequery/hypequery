import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { probeMeasures } = vi.hoisted(() => ({ probeMeasures: vi.fn() }));
vi.mock("@hypequery/onboard-engine/introspection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hypequery/onboard-engine/introspection")>()),
  probeMeasures,
}));

import {
  gateCopy,
  gateExecution,
  gateProtocol,
  gateSchemaReferences,
  staticGates,
  type GateId,
} from "./gates";
import { MAX_PROTOCOL_ISSUES, MORE_PROTOCOL_ISSUES } from "./protocol-issues";
import { describeIssuePath } from "./issue-path";
import { upgradeContract2To3 } from "@/lib/contracts/authored";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";

const column = (name: string, type: string, supported = true) => ({
  name,
  type,
  comment: "",
  supported,
});

const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        column("status", "LowCardinality(String)"),
        column("amount", "Decimal(18, 2)"),
        column("created_at", "DateTime"),
        column("customer_id", "UInt64"),
        column("org_id", "String"),
        column("tags", "Array(String)", false),
        column("pickup", "Tuple(city LowCardinality(String), lat Float64)", false),
      ],
    },
    {
      name: "customers",
      comment: "",
      supported: true,
      columns: [column("id", "UInt64"), column("name", "String"), column("org_id", "String")],
    },
    { name: "bad table", comment: "", supported: false, columns: [] },
  ],
};

beforeEach(() => {
  probeMeasures.mockReset();
});

/** Fixtures are plain JSON, edited freely to break one field at a time. */
type Json = Record<string, ReturnType<typeof JSON.parse>>;

const copy = (name: string) => ({
  label: name,
  description: `About ${name}.`,
});
const measureCopy = (name: string) => ({ ...copy(name), synonyms: [`${name} total`] });
const dimension = (name: string, type: string, source: string) => ({
  name,
  type,
  source: { kind: "column", column: source },
  filterable: true,
  groupable: true,
  ...copy(name),
});
const reference = (name: string) => ({ kind: "reference", name });
const comparison = (operator: string, field: string, value: unknown) => ({
  kind: "comparison",
  operator,
  left: reference(field),
  right: { kind: "literal", value },
});
const tuple = (...values: unknown[]) => ({ $hypequery: { type: "tuple", version: 1, values } });
const sql = (text: string, kind: string, dependency: string) => ({
  kind: "sql-expression",
  dialect: "clickhouse",
  sql: text,
  output: { kind },
  dependencies: [dependency],
});

/**
 * One model that uses every contract 2 feature the app executes: each base
 * aggregation shape, a filtered measure, a derived measure, filters, a
 * belongsTo/hasMany relationship pair, a tenant key, a time field, defaults,
 * limits, freshness and an access policy.
 */
function model(): Json {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        description: "Every paid order.",
        source: "orders",
        tenant: { kind: "required", field: "orgId" },
        timeField: "createdAt",
        defaults: { dimensions: ["status"], timeGrain: "month" },
        limits: { maxResultSize: 1000 },
        freshness: { maxAgeSeconds: 3600 },
        endpoint: {
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "required", mode: "auto-inject", column: "org_id" },
          path: "/api/analytics/datasets/orders/query",
        },
        dimensions: [
          dimension("status", "string", "status"),
          dimension("createdAt", "timestamp", "created_at"),
          dimension("customerId", "number", "customer_id"),
          dimension("orgId", "string", "org_id"),
        ],
        measures: [
          {
            name: "revenue",
            aggregation: "sum",
            field: "amount",
            filters: [],
            ...measureCopy("revenue"),
          },
          {
            name: "orderCount",
            aggregation: "count",
            field: "status",
            filters: [],
            ...measureCopy("orderCount"),
          },
          {
            name: "paidRevenue",
            aggregation: "sum",
            field: "amount",
            filters: [
              {
                kind: "comparison",
                operator: "eq",
                left: reference("status"),
                right: { kind: "literal", value: "paid" },
              },
            ],
            ...measureCopy("paidRevenue"),
          },
          {
            name: "lastStatus",
            aggregation: "argMax",
            field: "status",
            argField: "createdAt",
            filters: [],
            ...measureCopy("lastStatus"),
          },
          {
            name: "p95",
            aggregation: "percentile",
            field: "amount",
            level: 0.95,
            filters: [],
            ...measureCopy("p95"),
          },
          {
            name: "buyers",
            aggregation: "countDistinct",
            field: "customerId",
            filters: [],
            ...measureCopy("buyers"),
          },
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
            ...measureCopy("averageOrder"),
          },
        ],
        filters: [{ name: "status", field: "status", operators: ["eq", "in"], ...copy("status") }],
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
        description: "Everyone who has bought.",
        source: "customers",
        tenant: { kind: "not-required" },
        dimensions: [dimension("id", "number", "id"), dimension("name", "string", "name")],
        measures: [
          {
            name: "customerCount",
            aggregation: "count",
            field: "id",
            filters: [],
            ...measureCopy("customerCount"),
          },
        ],
        filters: [],
        relationships: [
          {
            name: "orders",
            kind: "hasMany",
            target: "orders",
            from: "id",
            to: "customerId",
            queryable: false,
          },
        ],
      },
    ],
  };
}

/** The model with one edit applied to a fresh copy of it. */
function edited(edit: (orders: Json, customers: Json, contract: Json) => void) {
  const contract = model();
  edit(contract.datasets[0], contract.datasets[1], contract);
  return contract;
}

const gateIssues = (contract: Json) =>
  staticGates(contract, schema).flatMap((gate) =>
    gate.issues.map((issue) => ({ gate: gate.gate, ...issue })),
  );

const measure = (orders: Json, name: string) =>
  orders.measures.find((item: Json) => item.name === name);

describe("staticGates", () => {
  it("passes a model that uses every parity feature", () => {
    expect(gateIssues(model())).toEqual([]);
  });

  it("accepts a dataset in another allowed database by its qualified source (decision 0018)", () => {
    const crm: DiscoveredSchema = {
      ...schema,
      databases: ["analytics", "crm"],
      tables: schema.tables.map((table) =>
        table.name === "customers" ? { ...table, name: "crm.customers", database: "crm" } : table,
      ),
    };
    const contract = model();
    const customers = contract.datasets.find((item: Json) => item.name === "customers");
    customers.source = "crm.customers";
    expect(staticGates(contract, crm).flatMap((gate) => gate.issues)).toEqual([]);
    customers.source = "billing.customers";
    expect(staticGates(contract, crm)[1]!.issues).toContainEqual({
      path: "$.datasets[1].source",
      message: 'Unknown or unsupported table "billing.customers".',
    });
  });

  it("blocks gates 2 and 3 when the protocol gate fails", () => {
    const gates = staticGates({ kind: "hypequery-deployment", version: 1, datasets: [] }, schema);
    expect(gates.map((gate) => [gate.gate, gate.ok])).toEqual([
      ["protocol", false],
      ["schema", false],
      ["copy", false],
    ]);
    expect(gates[0]!.issues[0]).toEqual({
      path: "$.version",
      message: "The contract version must be 2 or 3.",
    });
  });
});

/**
 * One fixture per parity feature: breaking it is reported by the right gate,
 * at the field that is wrong, with a message a person can act on.
 */
const breakages: [
  string,
  (orders: Json, customers: Json, contract: Json) => void,
  GateId,
  string,
  RegExp,
][] = [
  // Measures and aggregations
  [
    "an unknown aggregation",
    (o) => (o.measures[0].aggregation = "median"),
    "protocol",
    "$.datasets[0].measures[0].aggregation",
    /Unknown aggregation/,
  ],
  [
    "a percentile without a level",
    (o) => delete measure(o, "p95").level,
    "protocol",
    "$.datasets[0].measures[4].level",
    /percentile needs a level/,
  ],
  [
    "argMax without an argField",
    (o) => delete measure(o, "lastStatus").argField,
    "protocol",
    "$.datasets[0].measures[3].argField",
    /argMax and argMin need/,
  ],
  [
    "two measures with one name",
    (o) => (o.measures[1].name = "revenue"),
    "protocol",
    "$.datasets[0].measures",
    /share a name/,
  ],
  [
    "a sum over a string column",
    (o) => (o.measures[0].field = "status"),
    "schema",
    "$.datasets[0].measures[0].field",
    /sum needs a numeric column/,
  ],
  [
    "a measure over an unknown column",
    (o) => (o.measures[0].field = "price"),
    "schema",
    "$.datasets[0].measures[0].field",
    /"price" is not a supported column of orders/,
  ],
  [
    "a measure over an unsupported column",
    (o) => (o.measures[0].field = "tags"),
    "schema",
    "$.datasets[0].measures[0].field",
    /not a supported column/,
  ],
  [
    "an injected column",
    (o) => (o.measures[0].field = "amount`"),
    "protocol",
    "$.datasets[0].measures[0].field",
    /Not a valid name/,
  ],
  [
    "an argField on an unknown column",
    (o) => (measure(o, "lastStatus").argField = "updatedAt"),
    "schema",
    "$.datasets[0].measures[3].argField",
    /"updatedAt" is not a supported column/,
  ],
  [
    "a SQL measure",
    (o) => (o.measures[0].sql = sql("amount * 2", "number", "amount")),
    "schema",
    "$.datasets[0].measures[0].sql",
    /SQL measures can only be authored in code/,
  ],
  // Measure filters
  [
    "a measure filter that is not a comparison",
    (o) => (measure(o, "paidRevenue").filters = [{ kind: "literal", value: true }]),
    "schema",
    "$.datasets[0].measures[2].filters[0]",
    /must compare one field with a value/,
  ],
  [
    "a measure filter on an unknown column",
    (o) => (measure(o, "paidRevenue").filters[0].left = reference("state")),
    "schema",
    "$.datasets[0].measures[2].filters[0].left",
    /"state" is not a supported column/,
  ],
  [
    "a measure filter with the wrong value type",
    (o) => (measure(o, "paidRevenue").filters[0].right = { kind: "literal", value: true }),
    "schema",
    "$.datasets[0].measures[2].filters[0].right",
    /Compares a string column with a boolean value/,
  ],
  [
    "a filter on an argMax measure",
    (o) => (measure(o, "lastStatus").filters = [comparison("eq", "status", "paid")]),
    "schema",
    "$.datasets[0].measures[3].filters",
    /argMax measures cannot have filters/,
  ],
  [
    "a between with values of the wrong type",
    (o) => (measure(o, "paidRevenue").filters = [comparison("between", "amount", tuple("a", "z"))]),
    "schema",
    "$.datasets[0].measures[2].filters[0].right",
    /Compares a number column with a string value/,
  ],
  [
    "like on a time column",
    (o) => (measure(o, "paidRevenue").filters = [comparison("like", "createdAt", "2024%")]),
    "schema",
    "$.datasets[0].measures[2].filters[0].operator",
    /like needs a string column, not timestamp/,
  ],
  [
    "greater than on a string column",
    (o) => (measure(o, "paidRevenue").filters = [comparison("gt", "status", "a")]),
    "schema",
    "$.datasets[0].measures[2].filters[0].operator",
    /gt needs a number or timestamp column, not string/,
  ],
  // Derived measures
  [
    "a derived measure using an unknown measure",
    (o) => (measure(o, "averageOrder").uses[0].measure = "profit"),
    "protocol",
    "$.datasets[0].measures[6].uses[0].measure",
    /only use base measures/,
  ],
  [
    "a derived formula that skips an input",
    (o) => (measure(o, "averageOrder").expression.right = reference("total")),
    "protocol",
    "$.datasets[0].measures[6].expression",
    /must use every alias/,
  ],
  // Dimensions
  [
    "a dimension with the wrong type",
    (o) => (o.dimensions[0].type = "number"),
    "schema",
    "$.datasets[0].dimensions[0].type",
    /Column type is string, not number/,
  ],
  [
    "a SQL dimension",
    (o) => (o.dimensions[0].source = sql("lower(status)", "string", "status")),
    "schema",
    "$.datasets[0].dimensions[0].source",
    /SQL sources can only be authored in code/,
  ],
  [
    "a dimension without a label",
    (o) => delete o.dimensions[0].label,
    "copy",
    "$.datasets[0].dimensions[0]",
    /"status" is missing a label/,
  ],
  // Filters
  [
    "a filter on an unknown column",
    (o) => (o.filters[0].field = "state"),
    "schema",
    "$.datasets[0].filters[0].field",
    /"state" is not a supported column/,
  ],
  [
    "a filter without operators",
    (o) => (o.filters[0].operators = []),
    "protocol",
    "$.datasets[0].filters[0].operators",
    /at least one operator/,
  ],
  // Relationships
  [
    "a relationship to a missing dataset",
    (o) => (o.relationships[0].target = "accounts"),
    "protocol",
    "$.datasets[0].relationships[0].target",
    /not a dataset in this model/,
  ],
  [
    "a queryable hasMany relationship",
    (_, c) => (c.relationships[0].queryable = true),
    "protocol",
    "$.datasets[1].relationships[0].queryable",
    /hasMany relationships cannot be queryable/,
  ],
  [
    "a relationship from an unknown column",
    (o) => (o.relationships[0].from = "buyerId"),
    "schema",
    "$.datasets[0].relationships[0].from",
    /"buyerId" is not a supported column of orders/,
  ],
  [
    "a relationship to an unknown column",
    (o) => (o.relationships[0].to = "customerId"),
    "schema",
    "$.datasets[0].relationships[0].to",
    /"customerId" is not a supported column of customers/,
  ],
  [
    "join keys of different types",
    (o) => (o.relationships[0].to = "name"),
    "schema",
    "$.datasets[0].relationships[0].to",
    /different types: number and string/,
  ],
  // Tenant key
  [
    "a tenant key on an unknown column",
    (o) => (o.tenant.field = "tenantId"),
    "schema",
    "$.datasets[0].tenant.field",
    /"tenantId" is not a supported column/,
  ],
  [
    "a tenant key on a time column",
    (o) => (o.tenant.field = "createdAt"),
    "schema",
    "$.datasets[0].tenant.field",
    /must be a string or number column, not timestamp/,
  ],
  [
    "auto-injection without a tenant column",
    (o) => delete o.endpoint.tenant.column,
    "protocol",
    "$.datasets[0].endpoint.tenant.column",
    /needs the tenant column/,
  ],
  [
    "auto-injection on an unknown column",
    (o) => (o.endpoint.tenant.column = "tenant"),
    "schema",
    "$.datasets[0].endpoint.tenant.column",
    /"tenant" is not a supported column of orders/,
  ],
  [
    "an endpoint that disagrees with the tenant key",
    (o) => (o.endpoint.tenant = { kind: "not-required" }),
    "protocol",
    "$.datasets[0].endpoint.tenant",
    /must require a tenant exactly when/,
  ],
  // Time field and defaults
  [
    "a time field that is not a time column",
    (o) => (o.timeField = "status"),
    "schema",
    "$.datasets[0].timeField",
    /must be a date or time column/,
  ],
  [
    "a default dimension that does not exist",
    (o) => (o.defaults.dimensions = ["region"]),
    "protocol",
    "$.datasets[0].defaults.dimensions",
    /groupable dimensions/,
  ],
  [
    "a default grain without a time field",
    (_, c) => (c.defaults = { timeGrain: "day" }),
    "protocol",
    "$.datasets[1].defaults.timeGrain",
    /needs a time field/,
  ],
  // Limits, freshness and access
  [
    "a non-positive limit",
    (o) => (o.limits.maxResultSize = 0),
    "protocol",
    "$.datasets[0].limits.maxResultSize",
    /not allowed here/,
  ],
  [
    "a non-positive freshness",
    (o) => (o.freshness.maxAgeSeconds = -1),
    "protocol",
    "$.datasets[0].freshness.maxAgeSeconds",
    /not allowed here/,
  ],
  [
    "an unknown access policy",
    (o) => (o.endpoint.access = { kind: "anyone" }),
    "protocol",
    "$.datasets[0].endpoint.access.kind",
    /not allowed here/,
  ],
  [
    "public access",
    (o) => (o.endpoint.access = { kind: "public" }),
    "schema",
    "$.datasets[0].endpoint.access",
    /Datasets built in hypequery can't be public/,
  ],
  // Datasets
  [
    "an unknown table",
    (o) => (o.source = "invoices"),
    "schema",
    "$.datasets[0].source",
    /Unknown or unsupported table "invoices"/,
  ],
  [
    "a qualified table",
    (o) => (o.source = "analytics.orders"),
    "schema",
    "$.datasets[0].source",
    /Unknown or unsupported table/,
  ],
  [
    "an injected table",
    (o) => (o.source = "orders; DROP TABLE x"),
    "schema",
    "$.datasets[0].source",
    /Unknown or unsupported table/,
  ],
  [
    "an unsupported table",
    (o) => (o.source = "bad table"),
    "schema",
    "$.datasets[0].source",
    /Unknown or unsupported table/,
  ],
  [
    "a dataset without a description",
    (o) => delete o.description,
    "copy",
    "$.datasets[0]",
    /Missing description/,
  ],
  [
    "an unknown field",
    (o) => (o.colour = "red"),
    "protocol",
    "$.datasets[0].colour",
    /"colour" is not a field the contract allows here/,
  ],
];

describe("parity feature fixtures", () => {
  it.each(breakages)("reports %s at the field", (_, edit, gate, path, message) => {
    const issues = gateIssues(edited(edit));
    expect(issues).toContainEqual({ gate, path, message: expect.stringMatching(message) });
  });

  it("never shows a raw protocol code", () => {
    for (const [, edit] of breakages) {
      for (const issue of gateIssues(edited(edit))) expect(issue.message).not.toMatch(/HQ_/);
    }
  });

  // Contract 3 features stay refused until the app executes them.
  it.each([
    [
      "approxCountDistinct",
      (o: Json) => (o.measures[0].aggregation = "approxCountDistinct"),
      "$.datasets[0].measures[0].aggregation",
    ],
    ["segments", (o: Json) => (o.segments = []), "$.datasets[0].segments"],
  ])("refuses %s at the field", (_, edit, path) => {
    expect(gateProtocol(edited(edit)).issues.map((issue) => issue.path)).toContain(path);
  });
});

describe("gateProtocol", () => {
  it("reports every error in one pass, across items and datasets", () => {
    const contract = edited((orders, customers) => {
      orders.measures[0].aggregation = "median";
      orders.dimensions[1].type = "date";
      orders.filters[0].colour = "red";
      customers.dimensions[1].name = "full name";
      customers.relationships[0].queryable = true;
    });
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].dimensions[1].type",
      "$.datasets[0].measures[0].aggregation",
      "$.datasets[0].filters[0].colour",
      "$.datasets[1].dimensions[1].name",
      "$.datasets[1].relationships[0].queryable",
    ]);
  });

  it("reports several problems with the same item", () => {
    const contract = edited((orders) => {
      orders.measures[0].colour = "red";
      orders.measures[0].label = "";
    });
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].measures[0].colour",
      "$.datasets[0].measures[0].label",
    ]);
  });

  it("does not report references to a broken item as broken too", () => {
    // averageOrder and the relationship still name the broken measure and dimension.
    const contract = edited((orders) => {
      orders.measures[0].aggregation = "median";
      orders.dimensions[2].type = "integer";
    });
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].dimensions[2].type",
      "$.datasets[0].measures[0].aggregation",
    ]);
  });

  it("keeps a broken time field, so a default grain that relies on it is not reported", () => {
    const contract = edited((orders) => (orders.timeField = "1bad"));
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].timeField",
    ]);
  });

  it("keeps a broken tenant required, so the endpoint that requires one still agrees", () => {
    const contract = edited((orders) => (orders.tenant.field = ""));
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].tenant.field",
    ]);
  });

  it("drops only the unknown key inside a nested object", () => {
    const contract = edited((orders) => (orders.tenant.mode = "manual"));
    expect(gateProtocol(contract).issues).toEqual([
      {
        path: "$.datasets[0].tenant.mode",
        message: '"mode" is not a field the contract allows here.',
      },
    ]);
  });

  it("reports a mistyped derived measure kind once, saying what it should be", () => {
    const contract = edited((orders) => (measure(orders, "averageOrder").kind = "derivd"));
    expect(gateProtocol(contract).issues).toEqual([
      {
        path: "$.datasets[0].measures[6].kind",
        message: 'A measure\'s kind must be "derived". Leave it out for a base measure.',
      },
    ]);
  });

  it("keeps checking a dataset after two items share a name", () => {
    const contract = edited((orders) => {
      measure(orders, "paidRevenue").name = "revenue";
      // Checked after the measures, so wiping the dataset would hide it.
      orders.limits.maxResultSize = 0;
    });
    expect(gateProtocol(contract).issues.map((issue) => issue.path)).toEqual([
      "$.datasets[0].measures",
      "$.datasets[0].limits.maxResultSize",
    ]);
  });

  const medians = (count: number) =>
    edited((orders) => {
      orders.measures = Array.from({ length: count }, (_, i) => ({
        name: `m${i}`,
        aggregation: "median",
        field: "amount",
        filters: [],
      }));
    });

  it(`stops after ${MAX_PROTOCOL_ISSUES} errors and says there are more`, () => {
    const issues = gateProtocol(medians(40)).issues;
    expect(issues).toHaveLength(MAX_PROTOCOL_ISSUES + 1);
    expect(issues.at(-1)).toEqual({ path: "$", message: MORE_PROTOCOL_ISSUES });
  });

  it(`does not say there are more at exactly ${MAX_PROTOCOL_ISSUES} errors`, () => {
    const issues = gateProtocol(medians(MAX_PROTOCOL_ISSUES)).issues;
    expect(issues).toHaveLength(MAX_PROTOCOL_ISSUES);
    expect(issues.map((issue) => issue.message)).not.toContain(MORE_PROTOCOL_ISSUES);
  });

  it("reports a contract that is not an object", () => {
    expect(gateProtocol("nope").issues).toEqual([
      { path: "$", message: "Missing, or the wrong type of value." },
    ]);
  });
});

describe("gateSchemaReferences", () => {
  const issues = (contract: Json) =>
    gateSchemaReferences(contract as unknown as ProtocolDeploymentContract, schema).issues;

  it("allows count over any column and resolves fields through dimensions", () => {
    expect(issues(edited((o) => (o.measures[1].field = "orgId")))).toEqual([]);
  });

  it("allows dates in measure filters to be written as strings", () => {
    const contract = edited((o) => {
      measure(o, "paidRevenue").filters[0] = {
        kind: "comparison",
        operator: "gte",
        left: reference("createdAt"),
        right: { kind: "literal", value: "2026-01-01" },
      };
    });
    expect(issues(contract)).toEqual([]);
  });

  it("resolves a measure filter's field through named filters first, as the runtime does", () => {
    // A named filter "amount" over the status column: the value is compared with status.
    const contract = edited((o) => {
      o.filters.push({ name: "amount", field: "status", operators: ["eq"], ...copy("amount") });
      measure(o, "paidRevenue").filters = [comparison("eq", "amount", "paid")];
    });
    expect(issues(contract)).toEqual([]);
  });

  it("accepts null checks on any column type, with no value to type-check", () => {
    const check = (operator: string, field: string) => ({
      kind: "comparison",
      operator,
      left: reference(field),
    });
    const contract = edited((o) => {
      // A named filter that lists no null checks: fixed filters use them anyway.
      o.filters.push({ name: "state", field: "status", operators: ["eq"], ...copy("state") });
      measure(o, "paidRevenue").filters = [
        check("isNotNull", "createdAt"),
        check("isNull", "amount"),
        check("isNotNull", "status"),
        check("isNotNull", "state"),
      ];
      o.filters.push({
        name: "created",
        field: "createdAt",
        operators: ["gte", "isNull", "isNotNull"],
        ...copy("created"),
      });
    });
    expect(issues(contract)).toEqual([]);
  });

  it("still reports a null check on an unknown column", () => {
    const contract = edited((o) => {
      measure(o, "paidRevenue").filters = [
        { kind: "comparison", operator: "isNotNull", left: reference("churnedAt") },
      ];
    });
    expect(issues(contract)).toEqual([
      {
        path: "$.datasets[0].measures[2].filters[0].left",
        message: '"churnedAt" is not a supported column of orders.',
      },
    ]);
  });

  it("does not report a relationship into a dataset whose own table is unknown twice", () => {
    expect(issues(edited((_, c) => (c.source = "clients")))).toEqual([
      { path: "$.datasets[1].source", message: 'Unknown or unsupported table "clients".' },
    ]);
  });
});

describe("gateCopy", () => {
  it("allows base and derived measures without synonyms and preserves existing metadata", () => {
    const contract = edited((o) => {
      delete o.measures[0].synonyms;
      measure(o, "averageOrder").synonyms = [];
    });
    const snapshot = structuredClone(contract);
    expect(gateCopy(contract as unknown as ProtocolDeploymentContract).ok).toBe(true);
    expect(contract).toEqual(snapshot);
  });

  it("requires descriptions and labels", () => {
    const contract = edited((o) => {
      delete o.description;
      o.measures[0].synonyms = [];
      o.measures[0].label = "";
    });
    const result = gateCopy(contract as unknown as ProtocolDeploymentContract);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      "Missing description.",
      '"revenue" is missing a label.',
    ]);
  });
});

describe("filter issue paths on the contract 3 shape", () => {
  it("name the filter under allowedFilters, so the issue reads as that filter", () => {
    const contract = edited((o) => {
      o.filters.push({ name: "amountLike", field: "amount", operators: ["like"] });
    });
    const v3 = upgradeContract2To3(contract as unknown as ProtocolDeploymentContract);
    const issues = staticGates(v3, schema).flatMap((gate) => gate.issues);
    const operator = issues.find(
      (issue) => issue.message === "like is not supported for a number filter.",
    );
    expect(operator?.path).toMatch(/^\$\.datasets\[0\]\.allowedFilters\[\d+\]\.operators\[0\]$/);
    expect(describeIssuePath(v3, operator!.path)).toContain("amountLike");
    const copyIssue = gateCopy(v3).issues.find((issue) => issue.message.includes('"amountLike"'));
    expect(copyIssue?.path).toMatch(/^\$\.datasets\[0\]\.allowedFilters\[\d+\]$/);
    expect(describeIssuePath(v3, copyIssue!.path)).toContain("amountLike");
  });
});

describe("gateExecution", () => {
  const creds = {
    host: "https://ch.example.com",
    database: "analytics",
    username: "u",
    password: "p",
  };
  const contract = model() as unknown as ProtocolDeploymentContract;
  const probes = (status: (measure: string) => string) =>
    contract.datasets.flatMap((dataset) =>
      dataset.measures
        .filter((item) => !("kind" in item))
        .map((item) => ({ dataset: dataset.name, measure: item.name, status: status(item.name) })),
    );

  it("passes when every measure runs, derived ones included", async () => {
    probeMeasures.mockResolvedValue(probes(() => "ok"));
    expect((await gateExecution(creds, contract)).ok).toBe(true);
  });

  it("names failing measures at their path, and the derived measures that use them", async () => {
    probeMeasures.mockResolvedValue(probes((name) => (name === "revenue" ? "error" : "ok")));
    const result = await gateExecution(creds, contract);
    expect(result.issues).toEqual([
      {
        path: "$.datasets[0].measures[0]",
        message: 'Measure "revenue" failed to run on ClickHouse.',
      },
      {
        path: "$.datasets[0].measures[6]",
        message: 'Measure "averageOrder" uses a measure that failed to run on ClickHouse.',
      },
    ]);
  });

  it("checks a nested or total measure through the base measure it reads, however deep", async () => {
    const upgraded = upgradeContract2To3(contract);
    const multiStage = {
      ...upgraded,
      datasets: upgraded.datasets.map((dataset, i) =>
        i === 0
          ? {
              ...dataset,
              measures: [
                ...dataset.measures,
                {
                  kind: "nested",
                  name: "bestDay",
                  measure: "averageOrder",
                  grain: [],
                  timeGrain: "day",
                  then: "max",
                },
                { kind: "total", name: "best", measure: "bestDay", keep: [] },
              ],
            }
          : dataset,
      ),
    } as unknown as typeof upgraded;
    probeMeasures.mockResolvedValue(probes(() => "ok"));
    expect((await gateExecution(creds, multiStage)).issues).toEqual([]);

    probeMeasures.mockResolvedValue(probes((name) => (name === "revenue" ? "error" : "ok")));
    const failed = (await gateExecution(creds, multiStage)).issues.map((issue) => issue.message);
    expect(failed).toContain('Measure "best" uses a measure that failed to run on ClickHouse.');
  });

  it("says a skipped measure was not checked rather than that it failed", async () => {
    probeMeasures.mockResolvedValue(
      probes((name) => (name === "customerCount" ? "skipped" : "ok")),
    );
    const result = await gateExecution(creds, contract);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      {
        path: "$.datasets[1].measures[0]",
        message: expect.stringMatching(/was not checked: only the first 50 measures/),
      },
    ]);
  });

  it("keeps the connection failure reason on affected measures", async () => {
    const reason = "Authentication failed. Check the username, password, and access grants.";
    probeMeasures.mockResolvedValue(
      probes((name) => (name === "revenue" ? "error" : "ok")).map((probe) => ({
        ...probe,
        ...(probe.status === "error" ? { error: reason } : {}),
      })),
    );
    const result = await gateExecution(creds, contract);
    expect(result.ok).toBe(false);
    expect(result.issues[0]!.message).toBe(
      `Measure "revenue" failed to run on ClickHouse. ${reason}`,
    );
    expect(result.issues[1]!.message).toContain(reason);
  });
  it("preserves a sanitized connection error before any probes run", async () => {
    probeMeasures.mockRejectedValue(
      new ClickHouseConnectionError("Authentication failed. Check credentials."),
    );
    expect((await gateExecution(creds, contract)).issues).toEqual([
      { path: "$", message: "ClickHouse: Authentication failed. Check credentials." },
    ]);
  });

  it("fails closed when ClickHouse is unreachable", async () => {
    probeMeasures.mockImplementation(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await gateExecution(creds, contract)).toMatchObject({ ok: false, unreachable: true });
  });
  it("says access was refused, and doesn't treat it as a passing outage", async () => {
    probeMeasures.mockImplementation(async () => {
      throw new ClickHouseConnectionError("Not enough privileges.", 497, "access");
    });
    const result = await gateExecution(creds, contract);
    expect(result).toMatchObject({ ok: false });
    expect(result.unreachable).toBeUndefined();
    expect(result.issues[0]!.message).toBe("ClickHouse refused access: Not enough privileges.");
    expect(result.accessDenied).toBe(true);
  });
  it("marks the gate access-denied when a measure's table refuses access", async () => {
    probeMeasures.mockResolvedValue(
      probes((name) => (name === "revenue" ? "error" : "ok")).map((probe) => ({
        ...probe,
        ...(probe.status === "error" ? { error: "Access denied: Not enough privileges." } : {}),
      })),
    );
    expect(await gateExecution(creds, contract)).toMatchObject({ ok: false, accessDenied: true });
  });
});

describe("raw versioned-source measure gate", () => {
  it.each([
    "ReplacingMergeTree",
    "CollapsingMergeTree",
    "VersionedCollapsingMergeTree",
    "SummingMergeTree",
    "AggregatingMergeTree",
    "SharedReplacingMergeTree",
    "ReplicatedCollapsingMergeTree",
    "SharedSummingMergeTree",
    "SharedAggregatingMergeTree",
  ])("holds unsafe totals on %s with business wording", (engine) => {
    const discovered = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders" ? { ...table, engine } : table,
      ),
    };
    const raw = model();
    raw.datasets[0].measures.push({
      name: "averageAmount",
      aggregation: "avg",
      field: "amount",
      filters: [],
      ...measureCopy("averageAmount"),
    });
    const contract = raw as unknown as ProtocolDeploymentContract;
    const outcome = gateSchemaReferences(contract, discovered);
    for (const aggregation of ["sum", "count", "avg"]) {
      const index = contract.datasets[0]!.measures.findIndex(
        (measure) => !("kind" in measure) && measure.aggregation === aggregation,
      );
      expect(outcome.issues).toContainEqual({
        path: `$.datasets[0].measures[${index}]`,
        message: expect.stringContaining("Hold this measure"),
      });
    }
    expect(outcome.ok).toBe(false);
    const safety = outcome.issues.filter((issue) => issue.message.includes("Hold this measure"));
    expect(
      safety.every(
        (issue) => issue.message.includes('"orders"') && !issue.message.includes(engine),
      ),
    ).toBe(true);
    expect(safety).toHaveLength(4);
  });
  it("does not block ordinary tables or infer engine rules from column names", () => {
    expect(gateSchemaReferences(model() as unknown as ProtocolDeploymentContract, schema).ok).toBe(
      true,
    );
    expect(
      gateSchemaReferences(model() as unknown as ProtocolDeploymentContract, {
        ...schema,
        tables: schema.tables.map((table) => ({ ...table, engine: "MergeTree" })),
      }).ok,
    ).toBe(true);
  });
  it("follows discovered Distributed sources and does not treat filters as deduplication", () => {
    const discovered = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          engine: "Distributed",
          engineMetadata: {
            family: "Distributed",
            distributed: { database: "analytics", table: "orders_local" },
          },
        },
        { ...schema.tables[0]!, name: "orders_local", engine: "SharedReplacingMergeTree" },
        ...schema.tables.slice(1),
      ],
    };
    const contract = model();
    contract.datasets[0].measures[0].filters = [comparison("eq", "status", "paid")];
    const outcome = gateSchemaReferences(
      contract as unknown as ProtocolDeploymentContract,
      discovered,
    );
    expect(outcome.issues).toContainEqual({
      path: "$.datasets[0].measures[0]",
      message: expect.stringContaining('"orders_local"'),
    });
  });
});

describe("merge measures", () => {
  const states: DiscoveredSchema = {
    database: "analytics",
    truncated: false,
    tables: [
      {
        name: "daily_active_users",
        comment: "",
        supported: true,
        columns: [
          column("day", "Date"),
          column("users", "AggregateFunction(uniq, UUID)", false),
          column("events", "SimpleAggregateFunction(sum, UInt64)"),
        ],
      },
    ],
  };
  const issuesFor = (measure: Json, dimensions: Json[] = []) =>
    gateSchemaReferences(
      {
        kind: "hypequery-deployment",
        version: 2,
        datasets: [
          {
            name: "daily_active_users",
            source: "daily_active_users",
            tenant: { kind: "not-required" },
            dimensions,
            measures: [{ filters: [], ...measure }],
            filters: [],
            relationships: [],
          },
        ],
      } as unknown as ProtocolDeploymentContract,
      states,
    ).issues.map((issue) => issue.message);

  it("accepts a merge of the column's own states", () => {
    expect(
      issuesFor({ name: "active", aggregation: "merge", stateFunction: "uniq", field: "users" }),
    ).toEqual([]);
  });
  it("names the function the column stores, and refuses other uses of a state column", () => {
    expect(
      issuesFor({
        name: "active",
        aggregation: "merge",
        stateFunction: "uniqExact",
        field: "users",
      }),
    ).toEqual(['"users" stores uniq states, so merge it with uniq.']);
    expect(
      issuesFor({ name: "active", aggregation: "merge", stateFunction: "sum", field: "events" }),
    ).toEqual([`A merge measure reads a column of stored aggregate states; "events" isn't one.`]);
    expect(
      issuesFor({ name: "events", aggregation: "sum", field: "events" }, [
        dimension("users", "string", "users"),
      ]),
    ).toContain('"users" stores aggregate states; only a merge measure can read it.');
  });
});

describe("tuple-element dimensions", () => {
  const element = (name: string, type: string, field: string, kind = type) => ({
    ...dimension(name, type, ""),
    source: sql(`tupleElement(pickup, '${field}')`, kind, "pickup"),
  });
  const withElement = (dim: Json, edit?: (orders: Json) => void) =>
    edited((o) => {
      o.dimensions.push(dim);
      edit?.(o);
    });
  const at = "$.datasets[0].dimensions[4]";

  it("accepts the tupleElement source the app writes, and a filter on it", () => {
    expect(
      gateIssues(
        withElement(element("pickupCity", "string", "city"), (o) =>
          o.filters.push({
            name: "pickupCity",
            field: "pickupCity",
            operators: ["eq", "in"],
            ...copy("pickupCity"),
          }),
        ),
      ),
    ).toEqual([]);
    expect(gateIssues(withElement(element("pickupLat", "number", "lat")))).toEqual([]);
  });

  it("checks the element exists with the dimension's type", () => {
    expect(gateIssues(withElement(element("pickupZone", "string", "zone")))).toEqual([
      {
        gate: "schema",
        path: `${at}.source`,
        message: '"pickup.zone" is not a tuple element of orders.',
      },
    ]);
    expect(gateIssues(withElement(element("pickupCity", "number", "city")))).toEqual([
      {
        gate: "schema",
        path: `${at}.type`,
        message: "Tuple element type is string, not number.",
      },
    ]);
  });

  it("still refuses any other SQL, including look-alikes", () => {
    for (const source of [
      sql("tupleElement(pickup, 'city') || ''", "string", "pickup"),
      sql("tupleElement(pickup,'city')", "string", "pickup"),
    ]) {
      const issues = gateIssues(
        withElement({ ...element("pickupCity", "string", "city"), source }),
      );
      expect(issues.map((issue) => issue.message)).toContain(
        "SQL sources can only be authored in code. Map the dimension to a column.",
      );
    }
  });

  it("rejects mismatched SQL dependencies at protocol or schema validation", () => {
    for (const source of [
      sql("tupleElement(tags, 'city')", "string", "pickup"),
      { ...sql("tupleElement(pickup, 'city')", "string", "pickup"), dependencies: ["status"] },
    ]) {
      const issues = gateIssues(
        withElement({ ...element("pickupCity", "string", "city"), source }),
      );
      // Newer protocols reject the mismatch before the schema gate runs.
      expect(issues[0]).toMatchObject(
        issues[0]?.gate === "protocol"
          ? { gate: "protocol", message: "The contract is not valid." }
          : {
              gate: "schema",
              message: "SQL sources can only be authored in code. Map the dimension to a column.",
            },
      );
    }
  });

  it("keeps measures, the time field and the tenant key on columns", () => {
    const issues = gateIssues(
      withElement(element("pickupLat", "number", "lat"), (o) => {
        o.measures.push({
          name: "latSum",
          aggregation: "sum",
          field: "pickupLat",
          filters: [],
          ...measureCopy("latSum"),
        });
        o.tenant.field = "pickupLat";
      }),
    ).map((issue) => issue.message);
    expect(issues).toContain(
      '"pickupLat" reads a tuple element; only dimensions and filters can use it.',
    );
    expect(issues.filter((message) => message.includes("reads a tuple element"))).toHaveLength(2);
  });

  it("refuses a field named like a tuple column an element reads", () => {
    const messages = gateIssues(
      withElement(element("pickupCity", "string", "city"), (o) => {
        o.dimensions.push(dimension("pickup", "string", "status"));
        o.measures.push({
          name: "pickup",
          aggregation: "count",
          field: "status",
          filters: [],
          ...measureCopy("pickup"),
        });
      }),
    ).map((issue) => `${issue.path} ${issue.message}`);
    const clash = messages.filter((message) => message.includes("is the name of a tuple column"));
    expect(clash.map((message) => message.split(" ")[0])).toEqual([
      "$.datasets[0].dimensions[5].name",
      "$.datasets[0].measures[7].name",
    ]);
  });

  it("refuses measure filters on an element and operators its type doesn't allow", () => {
    const messages = gateIssues(
      withElement(element("pickupLat", "number", "lat"), (o) => {
        measure(o, "revenue").filters = [comparison("gt", "pickupLat", 50)];
        o.filters.push({
          name: "pickupLat",
          field: "pickupLat",
          operators: ["like"],
          ...copy("pickupLat"),
        });
      }),
    ).map((issue) => issue.message);
    expect(messages).toContain(
      '"pickupLat" reads a tuple element; only dimensions and filters can use it.',
    );
    expect(messages).toContain("like is not supported for a number filter.");
  });
});
