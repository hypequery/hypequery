import { type ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { gateProtocol } from "../checks/gates";
import { EMPTY_CONTRACT, SEMANTIC_DRAFT_TOOLS, applyTool, withEndpointPaths } from "./tools";
import { prepareAuthoredContract } from "@/lib/contracts";

const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        { name: "status", type: "LowCardinality(String)", comment: "", supported: true },
        { name: "amount", type: "Decimal(18, 2)", comment: "", supported: true },
        { name: "created_at", type: "DateTime", comment: "", supported: true },
        { name: "tags", type: "Array(String)", comment: "", supported: false },
      ],
    },
    { name: "bad table", comment: "", supported: false, columns: [] },
  ],
};

const orders = {
  name: "orders",
  table: "orders",
  description: "Every paid order.",
  time_dimension: "createdAt",
  dimensions: [
    {
      name: "status",
      column: "status",
      label: "Status",
      description: "Where the order is.",
      filterable: true,
      groupable: true,
    },
    {
      name: "createdAt",
      column: "created_at",
      label: "Order date",
      description: "When the order was placed.",
      filterable: true,
      groupable: true,
    },
  ],
  measures: [
    {
      name: "revenue",
      aggregation: "sum",
      column: "amount",
      label: "Revenue",
      description: "Total paid order value.",
      synonyms: ["sales", "turnover"],
      currency: "EUR",
    },
  ],
  filters: [
    {
      name: "status",
      dimension: "status",
      operators: ["eq", "in"],
      label: "Status",
      description: "Filter by status.",
    },
  ],
};

function withOrders(): ProtocolDeploymentContractAnyVersion {
  const outcome = applyTool("upsert_dataset", orders, EMPTY_CONTRACT, schema);
  expect(outcome.isError).toBe(false);
  return outcome.contract;
}

describe("tool definitions", () => {
  it("use closed objects throughout and are strict unless too large", () => {
    const closed = (node: unknown): boolean => {
      if (typeof node !== "object" || node === null) return true;
      const record = node as Record<string, unknown>;
      if (record.type === "object" && record.additionalProperties !== false) return false;
      return Object.values(record).every(closed);
    };
    for (const tool of SEMANTIC_DRAFT_TOOLS) {
      expect(tool.strict).toBe(
        [
          "upsert_dataset",
          "update_business_profile",
          "upsert_measure",
          "upsert_dimension",
          "set_access",
          "set_dataset_options",
        ].includes(tool.name)
          ? undefined
          : true,
      );
      expect(closed(tool.input_schema)).toBe(true);
    }
  });
});

describe("upsert_dataset", () => {
  it("builds a valid dataset with the server-chosen source, endpoint and tenant", () => {
    const outcome = applyTool("upsert_dataset", orders, EMPTY_CONTRACT, schema);

    expect(outcome).toMatchObject({ changed: true, isError: false });
    expect(gateProtocol(outcome.contract).ok).toBe(true);
    const dataset = outcome.contract.datasets[0]!;
    expect(dataset.source).toBe("orders");
    expect(dataset.tenant).toEqual({ kind: "not-required" });
    expect(dataset.endpoint).toEqual({
      access: { kind: "authenticated", roles: [], scopes: [] },
      tenant: { kind: "not-required" },
      path: "/api/analytics/datasets/orders/query",
    });
    expect(dataset.dimensions.map((dimension) => dimension.type)).toEqual(["string", "timestamp"]);
    expect(dataset.measures[0]).toMatchObject({ field: "amount", filters: [], currency: "EUR" });
  });

  it("reads a versioned table as current rows, from its engine rules", () => {
    const versioned: DiscoveredSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          engine: "ReplacingMergeTree",
          engineMetadata: {
            family: "ReplacingMergeTree",
            versionColumn: "version",
            deletedColumn: "is_deleted",
          },
        },
      ],
    };
    const outcome = applyTool("upsert_dataset", orders, EMPTY_CONTRACT, versioned);
    expect(gateProtocol(outcome.contract).ok).toBe(true);
    expect(outcome.contract.datasets[0]!.rowResolution).toEqual({
      kind: "final",
      engine: "replacing",
      deletedColumn: "is_deleted",
    });
    // A plain table never gets one, even when the dataset had one before.
    const plain = applyTool("upsert_dataset", orders, outcome.contract, schema);
    expect(plain.contract.datasets[0]!.rowResolution).toBeUndefined();
  });

  it("preserves configured access, tenant, limits and unrelated dataset metadata on assistant upsert", () => {
    const original = withOrders();
    const configured = {
      ...original,
      datasets: original.datasets.map((dataset) => ({
        ...dataset,
        owner: "Finance",
        tenant: { kind: "required" as const, field: "status" },
        endpoint: {
          ...dataset.endpoint!,
          access: {
            kind: "authenticated" as const,
            roles: ["Finance reader"],
            scopes: ["orders:read"],
          },
          tenant: { kind: "required" as const, mode: "auto-inject" as const, column: "status" },
          path: "/custom/orders",
          cacheTtlMs: 500,
          maxLimit: 100,
        },
        limits: { maxResultSize: 50 },
        freshness: { maxAgeSeconds: 60 },
        defaults: { dimensions: ["status"] },
      })),
    };
    const outcome = applyTool(
      "upsert_dataset",
      { ...orders, description: "Updated wording" },
      prepareAuthoredContract(configured).contract,
      schema,
    );
    expect(outcome.isError, outcome.content).toBe(false);
    expect(outcome.contract.datasets[0]).toMatchObject({
      ...configured.datasets[0],
      description: "Updated wording",
    });
    expect(configured.datasets[0]!.description).toBe(orders.description);
  });

  it("keeps an existing dataset without an endpoint unexposed", () => {
    const original = withOrders();
    const { endpoint, ...dataset } = original.datasets[0]!;
    expect(endpoint).toBeDefined();
    const outcome = applyTool(
      "upsert_dataset",
      orders,
      { ...original, datasets: [dataset] } as ProtocolDeploymentContractAnyVersion,
      schema,
    );
    expect(outcome.isError, outcome.content).toBe(false);
    expect(outcome.contract.datasets[0]).not.toHaveProperty("endpoint");
  });

  it.each([
    ["table with a semicolon", { table: "orders; DROP TABLE x" }],
    ["table with a backtick", { table: "orders`" }],
    ["table with a space", { table: "bad table" }],
    ["qualified table", { table: "other.orders" }],
    ["unknown table", { table: "customers" }],
  ])("rejects a %s", (_, patch) => {
    const outcome = applyTool("upsert_dataset", { ...orders, ...patch }, EMPTY_CONTRACT, schema);
    expect(outcome).toMatchObject({ isError: true, changed: false, contract: EMPTY_CONTRACT });
  });

  it.each([
    ["backtick", "amount`"],
    ["space", "total amount"],
    ["semicolon", "amount; DROP"],
    ["SQL expression", "sum(amount)"],
    ["unsupported type", "tags"],
    ["unknown column", "price"],
  ])("rejects a measure column with a %s", (_, column) => {
    const outcome = applyTool(
      "upsert_dataset",
      { ...orders, measures: [{ ...orders.measures[0], column }] },
      EMPTY_CONTRACT,
      schema,
    );
    expect(outcome.isError).toBe(true);
  });

  it("rejects an unsupported dimension column", () => {
    const outcome = applyTool(
      "upsert_dataset",
      { ...orders, dimensions: [{ ...orders.dimensions[0], column: "tags" }] },
      EMPTY_CONTRACT,
      schema,
    );
    expect(outcome.isError).toBe(true);
  });

  it("rejects raw SQL and unknown fields", () => {
    const outcome = applyTool(
      "upsert_dataset",
      { ...orders, measures: [{ ...orders.measures[0], sql: "1; DROP TABLE x" }] },
      EMPTY_CONTRACT,
      schema,
    );
    expect(outcome.isError).toBe(true);
  });

  it("rejects a sum over a string column (gate 2)", () => {
    const outcome = applyTool(
      "upsert_dataset",
      { ...orders, measures: [{ ...orders.measures[0], column: "status" }] },
      EMPTY_CONTRACT,
      schema,
    );
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain("numeric");
  });

  it("does not let a dataset that no longer matches the schema block other edits", () => {
    const contract = withOrders();
    // The `amount` column has since been dropped from ClickHouse.
    const rescanned: DiscoveredSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: schema.tables[0]!.columns.filter((column) => column.name !== "amount"),
        },
        {
          name: "customers",
          comment: "",
          supported: true,
          columns: [{ name: "country", type: "String", comment: "", supported: true }],
        },
      ],
    };

    const copyEdit = applyTool(
      "update_copy",
      { dataset: "orders", target: "dimension", name: "status", label: "Order status" },
      contract,
      rescanned,
    );
    expect(copyEdit.isError).toBe(false);

    const customers = applyTool(
      "upsert_dataset",
      {
        name: "customers",
        table: "customers",
        description: "Every customer.",
        dimensions: [
          {
            name: "country",
            column: "country",
            label: "Country",
            description: "Where they live.",
            filterable: true,
            groupable: true,
          },
        ],
        measures: [],
        filters: [],
      },
      contract,
      rescanned,
    );
    expect(customers.isError).toBe(false);
    expect(customers.contract.datasets.map((dataset) => dataset.name)).toEqual([
      "orders",
      "customers",
    ]);
  });

  it("keeps accepted examples when a dataset is replaced", () => {
    let contract = withOrders();
    contract = applyTool(
      "add_example",
      { dataset: "orders", example: "Orders last week?" },
      contract,
      schema,
    ).contract;
    contract = applyTool(
      "add_example",
      { dataset: "orders", measure: "revenue", example: "Revenue by month?" },
      contract,
      schema,
    ).contract;

    const outcome = applyTool("upsert_dataset", orders, contract, schema);

    expect(outcome.contract.datasets).toHaveLength(1);
    expect(outcome.contract.datasets[0]!.examples).toEqual(["Orders last week?"]);
    expect(outcome.contract.datasets[0]!.measures[0]!.examples).toEqual(["Revenue by month?"]);
  });
});

describe("add_example", () => {
  it("stores examples on the dataset without a measure", () => {
    const outcome = applyTool(
      "add_example",
      { dataset: "orders", example: "Which status is most common?" },
      withOrders(),
      schema,
    );
    expect(outcome.changed).toBe(true);
    expect(outcome.contract.datasets[0]!.examples).toEqual(["Which status is most common?"]);
    expect(outcome.contract.datasets[0]!.measures[0]!.examples).toBeUndefined();
  });

  it("stores examples on the named measure, once", () => {
    let contract = withOrders();
    for (let i = 0; i < 2; i++) {
      contract = applyTool(
        "add_example",
        { dataset: "orders", measure: "revenue", example: "Revenue this month?" },
        contract,
        schema,
      ).contract;
    }
    expect(contract.datasets[0]!.measures[0]!.examples).toEqual(["Revenue this month?"]);
    expect(contract.datasets[0]!.examples).toBeUndefined();
  });

  it("rejects an unknown measure", () => {
    const outcome = applyTool(
      "add_example",
      { dataset: "orders", measure: "profit", example: "Profit?" },
      withOrders(),
      schema,
    );
    expect(outcome.isError).toBe(true);
  });
});

describe("update_copy", () => {
  it("edits only the given wording", () => {
    const outcome = applyTool(
      "update_copy",
      { dataset: "orders", target: "measure", name: "revenue", label: "Sales" },
      withOrders(),
      schema,
    );
    expect(outcome.contract.datasets[0]!.measures[0]).toMatchObject({
      label: "Sales",
      description: "Total paid order value.",
      synonyms: ["sales", "turnover"],
    });
  });

  it("clears optional synonyms without adding publication issues", () => {
    const outcome = applyTool(
      "update_copy",
      { dataset: "orders", target: "measure", name: "revenue", synonyms: [] },
      withOrders(),
      schema,
    );
    expect(outcome.changed).toBe(true);
    expect(outcome.contract.datasets[0]!.measures[0]).not.toHaveProperty("synonyms");
    expect(JSON.parse(outcome.content).copyIssues).toEqual([]);
  });

  it("rejects a dataset label, which the protocol does not have", () => {
    const outcome = applyTool(
      "update_copy",
      { dataset: "orders", target: "dataset", label: "Orders" },
      withOrders(),
      schema,
    );
    expect(outcome.isError).toBe(true);
  });
});

describe("other tools", () => {
  it("removes a dataset", () => {
    const outcome = applyTool("remove_dataset", { name: "orders" }, withOrders(), schema);
    expect(outcome.contract.datasets).toEqual([]);
  });

  it("reports gates without changing the draft", () => {
    const contract = withOrders();
    const outcome = applyTool("check_gates", {}, contract, schema);
    expect(outcome).toMatchObject({ changed: false, isError: false, contract });
    expect(JSON.parse(outcome.content).gates.map((gate: { ok: boolean }) => gate.ok)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("rejects unknown tools", () => {
    expect(applyTool("run_sql", { sql: "SELECT 1" }, EMPTY_CONTRACT, schema).isError).toBe(true);
  });
});

describe("update_business_profile", () => {
  it("merges fields, replaces lists and leaves the contract alone", () => {
    const outcome = applyTool(
      "update_business_profile",
      { business_model: "Subscriptions", goals: ["Reduce churn"] },
      EMPTY_CONTRACT,
      schema,
      { summary: "Shoe shop.", goals: ["Old goal"] },
    );
    expect(outcome).toMatchObject({ changed: false, isError: false, contract: EMPTY_CONTRACT });
    expect(outcome.profile).toEqual({
      summary: "Shoe shop.",
      businessModel: "Subscriptions",
      goals: ["Reduce churn"],
    });
  });

  it("rejects unknown fields", () => {
    const outcome = applyTool("update_business_profile", { secret: "x" }, EMPTY_CONTRACT, schema);
    expect(outcome.isError).toBe(true);
    expect(outcome.profile).toBeUndefined();
  });
});

describe("withEndpointPaths", () => {
  it("gives datasets without a REST path the chat path and keeps existing paths", () => {
    const built = applyTool("upsert_dataset", orders, EMPTY_CONTRACT, schema).contract;
    const dataset = built.datasets[0]!;
    const legacy = {
      ...built,
      datasets: [{ ...dataset, endpoint: { ...dataset.endpoint!, path: undefined } }],
    } as ProtocolDeploymentContractAnyVersion;

    expect(withEndpointPaths(legacy)).toEqual(built);
    expect(withEndpointPaths(built)).toBe(built);
  });
});

describe("suggest_fields", () => {
  it("returns the Data Model's suggestions for a dataset's unmodeled columns", () => {
    const wider: DiscoveredSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [
            ...schema.tables[0]!.columns,
            { name: "customer_id", type: "String", comment: "", supported: true },
            { name: "discount", type: "Float64", comment: "", supported: true },
          ],
        },
      ],
    };
    const built = applyTool("upsert_dataset", orders, EMPTY_CONTRACT, wider);
    const outcome = applyTool("suggest_fields", { dataset: "orders" }, built.contract, wider);
    expect(outcome.changed).toBe(false);
    expect(JSON.parse(outcome.content)).toEqual({
      dataset: "orders",
      suggestions: [
        {
          kind: "measure",
          name: "distinct_customer_id",
          label: "Distinct Customer id",
          definition: "countDistinct(customer_id)",
          reason: "Identifier column · count distinct",
        },
        {
          kind: "measure",
          name: "sum_discount",
          label: "Total Discount",
          definition: "sum(discount)",
          reason: "Numeric column · sum",
        },
      ],
    });
    expect(applyTool("suggest_fields", { dataset: "nope" }, built.contract, wider).isError).toBe(
      true,
    );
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
        engine: "SharedAggregatingMergeTree",
        columns: [
          { name: "day", type: "Date", comment: "", supported: true },
          {
            name: "users",
            type: "AggregateFunction(uniq, Nullable(UUID))",
            comment: "",
            supported: false,
          },
          {
            name: "events",
            type: "SimpleAggregateFunction(sum, UInt64)",
            comment: "",
            supported: true,
          },
        ],
      },
    ],
  };
  const dau = (measures: unknown[]) => ({
    name: "daily_active_users",
    table: "daily_active_users",
    description: "Active users per day.",
    time_dimension: "day",
    dimensions: [
      {
        name: "day",
        column: "day",
        label: "Day",
        description: "The day.",
        filterable: true,
        groupable: true,
      },
    ],
    measures,
    filters: [],
  });
  const measure = (name: string, aggregation: string, column: string) => ({
    name,
    aggregation,
    column,
    label: name,
    description: name,
    synonyms: [],
  });

  it("reads the state function from the column, so the assistant only says merge", () => {
    const outcome = applyTool(
      "upsert_dataset",
      dau([measure("active_users", "merge", "users"), measure("events", "sum", "events")]),
      EMPTY_CONTRACT,
      states,
    );
    expect(outcome).toMatchObject({ changed: true, isError: false });
    expect(outcome.contract.datasets[0]!.measures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "active_users",
          aggregation: "merge",
          stateFunction: "uniq",
        }),
      ]),
    );
  });
  it("refuses a merge over a column that doesn't store states, and a sum over one that does", () => {
    const notState = applyTool(
      "upsert_dataset",
      dau([measure("active_users", "merge", "events")]),
      EMPTY_CONTRACT,
      states,
    );
    expect(notState.isError).toBe(true);
    const sumOfStates = applyTool(
      "upsert_dataset",
      dau([measure("active_users", "sum", "users")]),
      EMPTY_CONTRACT,
      states,
    );
    expect(sumOfStates.isError).toBe(true);
    expect(sumOfStates.content).toMatch(/only a merge measure can read it/);
  });
});
