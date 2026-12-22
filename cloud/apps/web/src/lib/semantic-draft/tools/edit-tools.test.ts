import type { ProtocolDeploymentContractAnyVersion, ProtocolIdentifier } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { staticGates } from "../checks/gates";
import { EMPTY_CONTRACT, applyTool, type ToolOutcome } from "./tools";
import type { JoinCheck } from "@hypequery/onboard-engine/join-check";
import { datasetAllowedFilters } from "@/lib/contracts";

// One fixture per contract 2 feature the assistant can now author.

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        column("order_id", "UInt64"),
        column("customer_id", "UInt64"),
        column("org_id", "String"),
        column("status", "LowCardinality(String)"),
        column("amount", "Decimal(18, 2)"),
        column("refund_amount", "Decimal(18, 2)"),
        column("discount_amount", "Decimal(18, 2)"),
        column("created_at", "DateTime"),
        {
          ...column("pickup", "Tuple(city LowCardinality(String), lat Float64)"),
          supported: false,
        },
      ],
    },
    {
      name: "customers",
      comment: "",
      supported: true,
      columns: [column("customer_id", "UInt64"), column("channel", "String")],
    },
  ],
};

const copy = (name: string) => ({ label: name, description: `The ${name}.` });

/** check_join measured orders.customer_id → customers.customer_id: unique, every key found. */
const joinChecks: JoinCheck[] = [
  {
    child: { table: "orders", column: "customer_id" },
    parent: { table: "customers", column: "customer_id" },
    status: "measured",
    reason: "",
    containment: 1,
    unique: true,
  },
];

function apply(
  contract: ProtocolDeploymentContractAnyVersion,
  name: string,
  input: unknown,
): ToolOutcome {
  return applyTool(name, input, contract, schema, {}, { joinChecks });
}

function applied(contract: ProtocolDeploymentContractAnyVersion, name: string, input: unknown) {
  const outcome = apply(contract, name, input);
  expect(outcome.content).not.toContain('"error"');
  expect(outcome).toMatchObject({ changed: true, isError: false });
  return outcome.contract;
}

function refusal(contract: ProtocolDeploymentContractAnyVersion, name: string, input: unknown) {
  const outcome = apply(contract, name, input);
  expect(outcome).toMatchObject({ changed: false, isError: true, contract });
  return JSON.stringify(JSON.parse(outcome.content).error);
}

function base(): ProtocolDeploymentContractAnyVersion {
  let contract = applied(EMPTY_CONTRACT, "upsert_dataset", {
    name: "orders",
    table: "orders",
    description: "Every order.",
    time_dimension: "createdAt",
    dimensions: [
      { name: "status", column: "status", ...copy("status"), filterable: true, groupable: true },
      {
        name: "createdAt",
        column: "created_at",
        ...copy("order date"),
        filterable: true,
        groupable: true,
      },
      {
        name: "customerId",
        column: "customer_id",
        ...copy("customer"),
        filterable: true,
        groupable: false,
      },
    ],
    measures: [
      {
        name: "revenue",
        aggregation: "sum",
        column: "amount",
        ...copy("revenue"),
        synonyms: ["sales"],
      },
      {
        name: "discounts",
        aggregation: "sum",
        column: "discount_amount",
        ...copy("discounts"),
        synonyms: ["promotions"],
      },
    ],
    filters: [],
  });
  contract = applied(contract, "upsert_dataset", {
    name: "customers",
    table: "customers",
    description: "Every customer.",
    dimensions: [
      {
        name: "customerId",
        column: "customer_id",
        ...copy("customer"),
        filterable: true,
        groupable: true,
      },
      { name: "channel", column: "channel", ...copy("channel"), filterable: true, groupable: true },
    ],
    measures: [],
    filters: [],
  });
  return contract;
}

const orders = (contract: ProtocolDeploymentContractAnyVersion) =>
  contract.datasets.find((dataset) => dataset.name === "orders")!;
const measure = (contract: ProtocolDeploymentContractAnyVersion, name: string) =>
  orders(contract).measures.find((item) => item.name === name);
const passes = (contract: ProtocolDeploymentContractAnyVersion) =>
  staticGates(contract, schema)
    .slice(0, 2)
    .every((gate) => gate.ok);

describe("upsert_measure", () => {
  it("adds a base measure without touching the rest of the dataset", () => {
    const before = base();
    const after = applied(before, "upsert_measure", {
      dataset: "orders",
      name: "refunds",
      aggregation: "sum",
      column: "refund_amount",
      ...copy("refunds"),
      synonyms: ["returns"],
      format: "currency",
      currency: "EUR",
    });
    expect(measure(after, "refunds")).toMatchObject({
      aggregation: "sum",
      field: "refund_amount",
      filters: [],
      format: "currency",
      currency: "EUR",
    });
    expect(orders(after).dimensions).toEqual(orders(before).dimensions);
    expect(passes(after)).toBe(true);
  });

  it("compiles a derived measure through the same parser as the table", () => {
    let contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "refunds",
      aggregation: "sum",
      column: "refund_amount",
      ...copy("refunds"),
      synonyms: ["returns"],
    });
    contract = applied(contract, "upsert_measure", {
      dataset: "orders",
      name: "net_revenue",
      aggregation: "derived",
      formula: "revenue - refunds - discounts",
      ...copy("net revenue"),
      synonyms: ["net sales"],
    });
    expect(measure(contract, "net_revenue")).toMatchObject({
      kind: "derived",
      uses: [
        { alias: "discounts", measure: "discounts" },
        { alias: "refunds", measure: "refunds" },
        { alias: "revenue", measure: "revenue" },
      ],
    });
    expect(passes(contract)).toBe(true);
  });

  it("refuses an invalid formula, a self-reference and a formula on a base measure", () => {
    const contract = base();
    const derived = {
      dataset: "orders",
      name: "ratio",
      aggregation: "derived",
      ...copy("ratio"),
      synonyms: ["r"],
    };
    expect(refusal(contract, "upsert_measure", { ...derived, formula: "revenue -" })).toContain(
      "The formula is not valid",
    );
    expect(refusal(contract, "upsert_measure", { ...derived, formula: "ratio * 2" })).toContain(
      "cannot use itself",
    );
    refusal(contract, "upsert_measure", { ...derived, formula: "missing - revenue" });
    expect(
      refusal(contract, "upsert_measure", {
        ...derived,
        aggregation: "sum",
        column: "amount",
        formula: "revenue",
      }),
    ).toContain("Only derived measures have a formula");
  });

  it("stores fixed filters as comparisons gate 2 accepts", () => {
    const contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "paidRevenue",
      aggregation: "sum",
      column: "amount",
      filters: [
        { field: "status", operator: "in", value: ["paid", "shipped"] },
        { field: "amount", operator: "gt", value: 0 },
      ],
      ...copy("paid revenue"),
      synonyms: ["paid sales"],
    });
    const filters = (measure(contract, "paidRevenue") as unknown as { filters: unknown[] }).filters;
    expect(filters).toHaveLength(2);
    expect(filters[0]).toMatchObject({ kind: "comparison", operator: "in" });
    expect(passes(contract)).toBe(true);
  });

  it("refuses a filter whose value does not fit its operator or column", () => {
    const input = {
      dataset: "orders",
      name: "paidRevenue",
      aggregation: "sum",
      column: "amount",
      ...copy("paid revenue"),
      synonyms: ["paid sales"],
    };
    refusal(base(), "upsert_measure", {
      ...input,
      filters: [{ field: "status", operator: "in", value: "paid" }],
    });
    expect(
      refusal(base(), "upsert_measure", {
        ...input,
        filters: [{ field: "status", operator: "gt", value: 5 }],
      }),
    ).toContain("gt needs");
  });

  it("stores value-free null checks on any column type, with no right side", () => {
    const contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "settledOrders",
      aggregation: "countDistinct",
      column: "order_id",
      filters: [
        { field: "createdAt", operator: "isNotNull" },
        { field: "status", operator: "isNotNull" },
        { field: "refund_amount", operator: "isNull" },
      ],
      ...copy("settled orders"),
      synonyms: ["settled"],
    });
    const filters = (measure(contract, "settledOrders") as unknown as { filters: unknown[] })
      .filters;
    expect(filters).toEqual([
      {
        kind: "comparison",
        operator: "isNotNull",
        left: { kind: "reference", name: "createdAt" },
      },
      { kind: "comparison", operator: "isNotNull", left: { kind: "reference", name: "status" } },
      {
        kind: "comparison",
        operator: "isNull",
        left: { kind: "reference", name: "refund_amount" },
      },
    ]);
    expect(passes(contract)).toBe(true);
  });

  it("refuses a value on a null check and a missing value elsewhere", () => {
    const input = {
      dataset: "orders",
      name: "settledOrders",
      aggregation: "countDistinct",
      column: "order_id",
      ...copy("settled orders"),
      synonyms: ["settled"],
    };
    expect(
      refusal(base(), "upsert_measure", {
        ...input,
        filters: [{ field: "createdAt", operator: "isNotNull", value: "1971-01-01" }],
      }),
    ).toContain("no value for isNull/isNotNull");
    refusal(base(), "upsert_measure", {
      ...input,
      filters: [{ field: "createdAt", operator: "isNotNull", value: null }],
    });
    refusal(base(), "upsert_measure", {
      ...input,
      filters: [{ field: "status", operator: "eq" }],
    });
  });

  it("renames in place and refuses renaming a measure a formula uses", () => {
    let contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "grossRevenue",
      original_name: "revenue",
      aggregation: "sum",
      column: "amount",
      ...copy("gross revenue"),
      synonyms: ["gross sales"],
    });
    expect(orders(contract).measures.map((item) => item.name)).toEqual([
      "grossRevenue",
      "discounts",
    ]);
    contract = applied(contract, "upsert_measure", {
      dataset: "orders",
      name: "net",
      aggregation: "derived",
      formula: "grossRevenue - discounts",
      ...copy("net"),
      synonyms: ["net"],
    });
    expect(
      refusal(contract, "upsert_measure", {
        dataset: "orders",
        name: "gross",
        original_name: "grossRevenue",
        aggregation: "sum",
        column: "amount",
        ...copy("gross"),
        synonyms: ["gross"],
      }),
    ).toContain('used by \\"net\\"');
    expect(
      refusal(contract, "upsert_measure", {
        dataset: "orders",
        name: "discounts",
        original_name: "grossRevenue",
        aggregation: "sum",
        column: "amount",
        ...copy("x"),
        synonyms: ["x"],
      }),
    ).toContain("used by");
  });
});

describe("remove_measure", () => {
  it("removes a measure and refuses one a derived measure uses", () => {
    let contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "net",
      aggregation: "derived",
      formula: "revenue - discounts",
      ...copy("net"),
      synonyms: ["net"],
    });
    expect(refusal(contract, "remove_measure", { dataset: "orders", name: "discounts" })).toContain(
      "used by",
    );
    contract = applied(contract, "remove_measure", { dataset: "orders", name: "net" });
    contract = applied(contract, "remove_measure", { dataset: "orders", name: "discounts" });
    expect(orders(contract).measures.map((item) => item.name)).toEqual(["revenue"]);
    refusal(contract, "remove_measure", { dataset: "orders", name: "nope" });
  });
});

describe("dimensions and filters", () => {
  it("adds a dimension with its column's type and display metadata", () => {
    const contract = applied(base(), "upsert_dimension", {
      dataset: "orders",
      name: "orgId",
      column: "org_id",
      ...copy("organisation"),
      filterable: true,
      groupable: false,
      sensitivity: "internal",
    });
    expect(orders(contract).dimensions.at(-1)).toMatchObject({
      name: "orgId",
      type: "string",
      source: { kind: "column", column: "org_id" },
      sensitivity: "internal",
    });
  });

  it("adds a named tuple element as its own dimension, which a filter can use", () => {
    let contract = applied(base(), "upsert_dimension", {
      dataset: "orders",
      name: "pickup_city",
      column: "pickup.city",
      ...copy("pickup city"),
      filterable: true,
      groupable: true,
    });
    expect(orders(contract).dimensions.at(-1)).toMatchObject({
      name: "pickup_city",
      type: "string",
      source: {
        kind: "sql-expression",
        sql: "tupleElement(pickup, 'city')",
        dependencies: ["pickup"],
      },
    });
    contract = applied(contract, "upsert_filter", {
      dataset: "orders",
      name: "pickup_city",
      dimension: "pickup_city",
      operators: ["eq", "in"],
      ...copy("pickup city"),
    });
    expect(datasetAllowedFilters(orders(contract)).at(-1)).toMatchObject({ field: "pickup_city" });
    expect(
      refusal(base(), "upsert_dimension", {
        dataset: "orders",
        name: "pickup_zone",
        column: "pickup.zone",
        ...copy("pickup zone"),
        filterable: true,
        groupable: true,
      }),
    ).toContain("not a named tuple element");
  });

  it("refuses an unsupported column", () => {
    expect(
      refusal(base(), "upsert_dimension", {
        dataset: "orders",
        name: "x",
        column: "nope",
        ...copy("x"),
        filterable: true,
        groupable: true,
      }),
    ).toContain("not a supported column");
  });

  it("names a filter after its dimension and removes it with the dimension", () => {
    let contract = applied(base(), "upsert_filter", {
      dataset: "orders",
      name: "status_filter",
      dimension: "status",
      operators: ["eq", "in", "eq"],
      ...copy("status filter"),
    });
    expect(
      datasetAllowedFilters(orders(contract)).find((item) => item.field === "status"),
    ).toMatchObject({
      name: "status",
      operators: ["eq", "in"],
    });
    expect(
      refusal(contract, "remove_dimension", { dataset: "orders", name: "createdAt" }),
    ).toContain("time field");
    contract = applied(contract, "remove_dimension", { dataset: "orders", name: "status" });
    expect(orders(contract).dimensions.map((item) => item.name)).not.toContain("status");
    expect(datasetAllowedFilters(orders(contract)).some((item) => item.field === "status")).toBe(
      false,
    );
  });

  it("lets a filter of any type opt in to null checks, which fixed filters use unlisted", () => {
    let contract = applied(base(), "upsert_filter", {
      dataset: "orders",
      name: "orderDate",
      dimension: "createdAt",
      operators: ["gte", "lt", "isNull", "isNotNull"],
      ...copy("order date filter"),
    });
    contract = applied(contract, "upsert_filter", {
      dataset: "orders",
      name: "status",
      dimension: "status",
      operators: ["eq"],
      ...copy("status filter"),
    });
    expect(
      datasetAllowedFilters(orders(contract)).find((item) => item.name === "createdAt"),
    ).toMatchObject({
      operators: ["gte", "lt", "isNull", "isNotNull"],
    });
    contract = applied(contract, "upsert_measure", {
      dataset: "orders",
      name: "statusedRevenue",
      aggregation: "sum",
      column: "amount",
      filters: [{ field: "status", operator: "isNotNull" }],
      ...copy("revenue with a status"),
      synonyms: ["statused"],
    });
    expect(passes(contract)).toBe(true);
  });

  it("refuses a filter on an unknown dimension", () => {
    refusal(base(), "upsert_filter", {
      dataset: "orders",
      name: "x",
      dimension: "nope",
      operators: ["eq"],
      ...copy("x"),
    });
  });
});

describe("relationships", () => {
  it("joins orders to customers many-to-one and survives replacing the dataset", () => {
    let contract = applied(base(), "upsert_relationship", {
      dataset: "orders",
      name: "customer",
      kind: "belongsTo",
      target: "customers",
      from: "customer_id",
      to: "customer_id",
      queryable: true,
    });
    expect(orders(contract).relationships).toEqual([
      {
        name: "customer",
        kind: "belongsTo",
        target: "customers",
        from: "customer_id",
        to: "customer_id",
        queryable: true,
      },
    ]);
    expect(passes(contract)).toBe(true);

    const replaced = applied(contract, "upsert_dataset", {
      name: "orders",
      table: "orders",
      description: "Every order, again.",
      dimensions: [
        { name: "status", column: "status", ...copy("status"), filterable: true, groupable: true },
      ],
      measures: [
        {
          name: "revenue",
          aggregation: "sum",
          column: "amount",
          ...copy("revenue"),
          synonyms: ["sales"],
        },
      ],
      filters: [],
    });
    expect(orders(replaced).relationships).toEqual(orders(contract).relationships);

    contract = applied(contract, "remove_relationship", { dataset: "orders", name: "customer" });
    expect(orders(contract).relationships).toEqual([]);
  });

  it("refuses an unknown target and mismatched key types", () => {
    const join = {
      dataset: "orders",
      name: "customer",
      kind: "belongsTo",
      target: "customers",
      from: "customer_id",
      to: "customer_id",
      queryable: true,
    };
    expect(refusal(base(), "upsert_relationship", { ...join, target: "nope" })).toContain(
      "No dataset",
    );
    expect(refusal(base(), "upsert_relationship", { ...join, from: "org_id" })).toContain(
      "different types",
    );
  });
});

describe("relationship evidence", () => {
  const join = {
    dataset: "orders",
    name: "customer",
    kind: "belongsTo",
    target: "customers",
    from: "customer_id",
    to: "customer_id",
    queryable: true,
  };
  const withEvidence = (input: unknown, evidence: JoinCheck[]) =>
    applyTool("upsert_relationship", input, base(), schema, {}, { joinChecks: evidence });
  // 218,006 rows, 216,509 keys: the booking_ref case from the hq_feedback re-test.
  const repeated: JoinCheck = {
    ...joinChecks[0]!,
    childRows: 10_000,
    childKeys: 9_980,
    matchedKeys: 9_980,
    containment: 1,
    parentRows: 218_006,
    parentKeys: 216_509,
    repeatedKeys: 1_497,
    unique: false,
    parentUniqueness: 216_509 / 218_006,
    fanOutRows: 15,
  };

  it("refuses a many-to-one join with no check_join evidence", () => {
    const outcome = withEvidence(join, []);
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain("call check_join for orders.customer_id");
  });

  it("returns a ~99% unique key to the model with its evidence, and adds it once the user confirms", () => {
    const refused = withEvidence(join, [repeated]);
    expect(refused).toMatchObject({ isError: true, changed: false });
    expect(refused.content).toContain(
      "1,497 customer_id values repeat in customers (99.3% unique)",
    );
    expect(refused.content).toContain("15 of 10,000 sampled orders rows");
    expect(refused.content).toContain("Hold this join");
    const confirmed = withEvidence({ ...join, user_confirmed: true }, [repeated]);
    expect(confirmed).toMatchObject({ isError: false, changed: true });
  });

  it("returns poorly contained keys too, but leaves one-to-many joins and unchanged joins alone", () => {
    const orphans = withEvidence(join, [{ ...joinChecks[0]!, containment: 0.3 }]);
    expect(orphans.isError).toBe(true);
    const hasMany = {
      ...join,
      dataset: "customers",
      name: "orders",
      kind: "hasMany",
      target: "orders",
    };
    expect(withEvidence(hasMany, []).content).not.toContain("check_join");
    const joined = applied(base(), "upsert_relationship", join);
    const toggled = applyTool("upsert_relationship", join, joined, schema, {}, { joinChecks: [] });
    expect(toggled.isError).toBe(false);
  });
});

describe("dimension dependents", () => {
  it("refuses removing or renaming a dimension a measure aggregates by name", () => {
    const contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "buyers",
      aggregation: "countDistinct",
      column: "customerId",
      ...copy("buyers"),
      synonyms: [],
    });
    expect(refusal(contract, "remove_dimension", { dataset: "orders", name: "customerId" })).toBe(
      JSON.stringify('"customerId" is used by measure "buyers". Update those before removing it.'),
    );
    expect(
      refusal(contract, "upsert_dimension", {
        dataset: "orders",
        name: "customer",
        original_name: "customerId",
        column: "customer_id",
        ...copy("customer"),
        filterable: true,
        groupable: false,
      }),
    ).toBe(
      JSON.stringify('"customerId" is used by measure "buyers". Update those before renaming it.'),
    );
  });

  it("refuses removing a dimension another dataset's defaults read through a join", () => {
    let contract = applied(base(), "upsert_relationship", {
      dataset: "orders",
      name: "customer",
      kind: "belongsTo",
      target: "customers",
      from: "customerId",
      to: "customerId",
      queryable: true,
    });
    // Set in the editor: the assistant's own defaults name this dataset's dimensions only.
    contract = {
      ...contract,
      datasets: contract.datasets.map((item) =>
        item.name === "orders"
          ? { ...item, defaults: { dimensions: ["customer.channel" as ProtocolIdentifier] } }
          : item,
      ),
    } as ProtocolDeploymentContractAnyVersion;
    expect(refusal(contract, "remove_dimension", { dataset: "customers", name: "channel" })).toBe(
      JSON.stringify(
        '"channel" is used by the default dimensions of "orders". Update those before removing it.',
      ),
    );
  });

  it("keeps the wording for the dependents it always named", () => {
    const contract = applied(base(), "upsert_filter", {
      dataset: "orders",
      name: "ordered",
      dimension: "createdAt",
      operators: ["gte"],
      ...copy("order date"),
    });
    expect(refusal(contract, "remove_dimension", { dataset: "orders", name: "createdAt" })).toBe(
      JSON.stringify('"createdAt" is used by the time field. Update those before removing it.'),
    );
  });
});

describe("set_access", () => {
  it("scopes rows by a tenant column, narrows access and sets limits", () => {
    const contract = applied(base(), "set_access", {
      dataset: "orders",
      tenant_column: "org_id",
      roles: ["analyst"],
      scopes: ["orders:read"],
      max_rows: 5000,
      cache_seconds: 60,
    });
    const dataset = orders(contract);
    expect(dataset.tenant).toEqual({ kind: "required", field: "org_id" });
    expect(dataset.endpoint).toMatchObject({
      access: { kind: "authenticated", roles: ["analyst"], scopes: ["orders:read"] },
      tenant: { kind: "required", mode: "auto-inject", column: "org_id" },
      maxLimit: 5000,
      cacheTtlMs: 60_000,
      path: "/api/analytics/datasets/orders/query",
    });
    expect(passes(contract)).toBe(true);

    const cleared = applied(contract, "set_access", {
      dataset: "orders",
      tenant_column: null,
      max_rows: null,
    });
    expect(orders(cleared).tenant).toEqual({ kind: "not-required" });
    expect(orders(cleared).endpoint).toMatchObject({
      access: { roles: ["analyst"] },
      tenant: { kind: "not-required" },
      cacheTtlMs: 60_000,
    });
    expect(orders(cleared).endpoint).not.toHaveProperty("maxLimit");
  });

  it("refuses a tenant key that is not a string or number column", () => {
    expect(refusal(base(), "set_access", { dataset: "orders", tenant_column: "nope" })).toContain(
      "not a supported column",
    );
    expect(
      refusal(base(), "set_access", { dataset: "orders", tenant_column: "created_at" }),
    ).toContain("tenant key");
  });

  it("keeps tenant scoping when the dataset is replaced", () => {
    const scoped = applied(base(), "set_access", { dataset: "orders", tenant_column: "org_id" });
    const replaced = applied(scoped, "upsert_dataset", {
      name: "orders",
      table: "orders",
      description: "Every order.",
      dimensions: [],
      measures: [],
      filters: [],
    });
    expect(orders(replaced).tenant).toEqual({ kind: "required", field: "org_id" });
    expect(orders(replaced).endpoint?.tenant).toMatchObject({ column: "org_id" });
  });
});

describe("set_dataset_options", () => {
  it("sets and clears defaults, freshness, owner and limits", () => {
    const contract = applied(base(), "set_dataset_options", {
      dataset: "orders",
      default_dimensions: ["status"],
      default_time_grain: "month",
      freshness_max_age_seconds: 3600,
      owner: "Finance",
      max_dimensions: 5,
      max_result_size: 10_000,
    });
    expect(orders(contract)).toMatchObject({
      defaults: { dimensions: ["status"], timeGrain: "month" },
      freshness: { maxAgeSeconds: 3600 },
      owner: "Finance",
      limits: { maxDimensions: 5, maxResultSize: 10_000 },
      timeField: "createdAt",
    });
    const cleared = applied(contract, "set_dataset_options", {
      dataset: "orders",
      time_dimension: null,
      default_dimensions: [],
      default_time_grain: null,
      freshness_max_age_seconds: null,
      owner: null,
      max_dimensions: null,
      max_result_size: null,
    });
    for (const key of ["defaults", "freshness", "owner", "limits", "timeField"])
      expect(orders(cleared)).not.toHaveProperty(key);
  });

  it("refuses unknown dimensions and a non-timestamp time field", () => {
    refusal(base(), "set_dataset_options", { dataset: "orders", default_dimensions: ["nope"] });
    expect(
      refusal(base(), "set_dataset_options", { dataset: "orders", time_dimension: "status" }),
    ).toContain("time field");
  });
});

describe("update_copy metadata", () => {
  it("sets display metadata on a measure", () => {
    const contract = applied(base(), "update_copy", {
      dataset: "orders",
      target: "measure",
      name: "revenue",
      format: "currency",
      currency: "USD",
      unit: "dollars",
    });
    expect(measure(contract, "revenue")).toMatchObject({
      format: "currency",
      currency: "USD",
      unit: "dollars",
      label: "revenue",
    });
  });
});

it("refuses edits to an unknown dataset", () => {
  expect(refusal(base(), "remove_filter", { dataset: "nope", name: "x" })).toContain(
    'No dataset \\"nope\\"',
  );
});

describe("replacing an item keeps what the call leaves out", () => {
  it("keeps a measure's fixed filters and metadata unless the call sets them", () => {
    let contract = applied(base(), "upsert_measure", {
      dataset: "orders",
      name: "paid",
      aggregation: "sum",
      column: "amount",
      filters: [{ field: "status", operator: "eq", value: "paid" }],
      format: "currency",
      ...copy("paid"),
      synonyms: ["paid sales"],
    });
    contract = applied(contract, "upsert_measure", {
      dataset: "orders",
      name: "paid",
      aggregation: "sum",
      column: "amount",
      label: "Paid revenue",
      description: "Revenue from paid orders.",
      synonyms: ["paid sales"],
    });
    expect(measure(contract, "paid")).toMatchObject({
      label: "Paid revenue",
      format: "currency",
      filters: [{ kind: "comparison", operator: "eq" }],
    });
    contract = applied(contract, "upsert_measure", {
      dataset: "orders",
      name: "paid",
      aggregation: "sum",
      column: "amount",
      filters: [],
      ...copy("all"),
      synonyms: ["all"],
    });
    expect(measure(contract, "paid")).toMatchObject({ filters: [] });
  });

  it("keeps a dimension's synonyms and sensitivity and a filter's synonyms", () => {
    let contract = applied(base(), "upsert_dimension", {
      dataset: "orders",
      name: "orgId",
      column: "org_id",
      ...copy("organisation"),
      synonyms: ["account"],
      filterable: true,
      groupable: true,
      sensitivity: "internal",
    });
    contract = applied(contract, "upsert_dimension", {
      dataset: "orders",
      name: "orgId",
      column: "org_id",
      ...copy("organisation"),
      filterable: false,
      groupable: true,
    });
    expect(orders(contract).dimensions.at(-1)).toMatchObject({
      filterable: false,
      synonyms: ["account"],
      sensitivity: "internal",
    });
    contract = applied(contract, "upsert_filter", {
      dataset: "orders",
      name: "status",
      dimension: "status",
      operators: ["eq"],
      ...copy("status"),
      synonyms: ["state"],
    });
    contract = applied(contract, "upsert_filter", {
      dataset: "orders",
      name: "status",
      dimension: "status",
      operators: ["eq", "in"],
      ...copy("status"),
    });
    expect(datasetAllowedFilters(orders(contract))[0]).toMatchObject({ synonyms: ["state"] });
  });
});

it("refuses an edit to one dataset that breaks another dataset's join", () => {
  const joined = applied(base(), "upsert_relationship", {
    dataset: "orders",
    name: "customer",
    kind: "belongsTo",
    target: "customers",
    from: "customer_id",
    to: "customerId",
    queryable: true,
  });
  // customers.customerId keeps its name but now maps to a string column.
  expect(
    refusal(joined, "upsert_dimension", {
      dataset: "customers",
      name: "customerId",
      column: "channel",
      ...copy("customer"),
      filterable: true,
      groupable: true,
    }),
  ).toContain("different types");
});
