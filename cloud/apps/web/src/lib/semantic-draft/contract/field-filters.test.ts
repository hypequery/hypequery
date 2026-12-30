import {
  prepareProtocolDeploymentContract,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { rehydrateProtocolDeploymentContract } from "@hypequery/datasets";
import { buildDatasetInputSchema } from "@hypequery/datasets/schemas";
import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { gateSchemaReferences } from "../checks/gates";
import { defaultFilterOperators, filterNameOf, isGeneratedFieldFilter } from "./field-filters";
import { applyTool } from "../tools/tools";
import { datasetAllowedFilters, prepareAuthoredContract } from "@/lib/contracts";

const endpoint = {
  access: { kind: "authenticated", roles: [], scopes: [] },
  tenant: { kind: "not-required" },
} as const;
type Column = readonly [name: string, type: "string" | "number" | "boolean" | "timestamp"];
const CLICKHOUSE_TYPES = {
  string: "String",
  number: "UInt64",
  boolean: "Bool",
  timestamp: "DateTime",
} as const;

/** Each table's columns; every one becomes a filterable dimension unless listed below. */
const TABLES: Record<string, readonly Column[]> = {
  tenants: [
    ["tenant_id", "string"],
    ["name", "string"],
    ["plan", "string"],
    ["region", "string"],
    ["created_at", "timestamp"],
  ],
  users: [
    ["user_id", "string"],
    ["tenant_id", "string"],
    ["country", "string"],
    ["is_internal", "boolean"],
    ["created_at", "timestamp"],
  ],
  subscriptions: [
    ["subscription_id", "string"],
    ["tenant_id", "string"],
    ["plan", "string"],
    ["status", "string"],
    ["started_at", "timestamp"],
    ["canceled_at", "timestamp"],
    ["mrr", "number"],
  ],
  invoices: [
    ["invoice_id", "string"],
    ["tenant_id", "string"],
    ["status", "string"],
    ["total", "number"],
    ["issued_at", "timestamp"],
    ["paid_at", "timestamp"],
  ],
  events: [
    ["event_id", "string"],
    ["tenant_id", "string"],
    ["user_id", "string"],
    ["event_name", "string"],
    ["country", "string"],
    ["occurred_at", "timestamp"],
  ],
};
const NOT_FILTERABLE: Record<string, readonly string[]> = { events: ["event_id"] };

/** The drafter's names on the published `hq_saas` model: two or three per dataset. */
const DRAFTED_FILTERS: Record<string, readonly [name: string, field: string, ops: string[]][]> = {
  tenants: [
    ["plan_filter", "plan", ["eq", "in"]],
    ["region_filter", "region", ["eq", "in"]],
  ],
  users: [
    ["country_filter", "country", ["eq", "in"]],
    ["created_filter", "created_at", ["gte", "lt"]],
  ],
  subscriptions: [
    ["plan_filter", "plan", ["eq", "in"]],
    ["status_filter", "status", ["eq", "in"]],
  ],
  invoices: [
    ["status_filter", "status", ["eq"]],
    ["issued_filter", "issued_at", ["gte", "lt", "between"]],
  ],
  events: [
    ["event_name_filter", "event_name", ["eq", "in"]],
    ["occurred_filter", "occurred_at", ["gte", "lt"]],
    ["event_country", "country", ["eq"]],
  ],
};

const RELATIONSHIPS: Record<
  string,
  readonly [name: string, target: string, from: string, to: string][]
> = {
  users: [["tenant", "tenants", "tenant_id", "tenant_id"]],
  subscriptions: [["tenant", "tenants", "tenant_id", "tenant_id"]],
  invoices: [["tenant", "tenants", "tenant_id", "tenant_id"]],
  events: [
    ["user", "users", "user_id", "user_id"],
    ["tenant", "tenants", "tenant_id", "tenant_id"],
  ],
};

const hqSaas: ProtocolDeploymentContractAnyVersion = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: Object.entries(TABLES).map(([name, columns]) => ({
    name,
    source: name,
    tenant: { kind: "not-required" },
    endpoint,
    timeField: columns.find(([, type]) => type === "timestamp")![0],
    dimensions: columns.map(([column, type]) => ({
      name: column,
      type,
      source: { kind: "column", column },
      filterable: !(NOT_FILTERABLE[name] ?? []).includes(column),
      groupable: true,
    })),
    measures: [
      { name: "count", aggregation: "count", field: columns[0]![0], filters: [] },
      ...(name === "invoices"
        ? [
            {
              name: "paid_revenue",
              aggregation: "sum",
              field: "total",
              // Names the drafted filter, so that name stays as an alias.
              filters: [
                {
                  kind: "comparison",
                  operator: "eq",
                  left: { kind: "reference", name: "status_filter" },
                  right: { kind: "literal", value: "paid" },
                },
              ],
            },
          ]
        : []),
    ],
    filters: (DRAFTED_FILTERS[name] ?? []).map(([filter, field, operators]) => ({
      name: filter,
      field,
      operators,
      label: `${field} filter`,
    })),
    relationships: (RELATIONSHIPS[name] ?? []).map(([relationship, target, from, to]) => ({
      name: relationship,
      kind: "belongsTo",
      target,
      from,
      to,
      queryable: true,
    })),
  })),
}).contract;

const schema: DiscoveredSchema = {
  database: "hq_saas",
  truncated: false,
  tables: Object.entries(TABLES).map(([name, columns]) => ({
    name,
    supported: true,
    comment: "",
    columns: columns.map(([column, type]) => ({
      name: column,
      type: CLICKHOUSE_TYPES[type],
      supported: true,
      comment: "",
    })),
  })),
};

const SAMPLE = { string: "x", number: 1, boolean: true, timestamp: "2026-01-01" } as const;

/** Whether the query schema Core builds for `dataset` accepts `filter`. */
function accepts(
  contract: ProtocolDeploymentContractAnyVersion,
  dataset: string,
  field: string,
  value: unknown,
  operator = "eq",
) {
  const registry = rehydrateProtocolDeploymentContract(prepareAuthoredContract(contract).contract);
  const input = buildDatasetInputSchema(registry[dataset]!);
  return input.safeParse({ measures: ["count"], filters: [{ field, operator, value }] }).success;
}

const datasetOf = (contract: ProtocolDeploymentContractAnyVersion, name: string) =>
  contract.datasets.find((item) => item.name === name)!;
const filtersOf = (contract: ProtocolDeploymentContractAnyVersion, dataset: string) =>
  datasetAllowedFilters(datasetOf(contract, dataset));
/** An operator `column` allows: the first declared on its field, else eq. */
const operatorFor = (
  contract: ProtocolDeploymentContractAnyVersion,
  dataset: string,
  column: string,
) => filtersOf(contract, dataset).find((filter) => filter.field === column)?.operators[0] ?? "eq";

/** What the app generates: a filter named after every filterable dimension. */
const withGeneratedFilters = (
  contract: ProtocolDeploymentContractAnyVersion,
): ProtocolDeploymentContractAnyVersion =>
  prepareProtocolDeploymentContract({
    ...contract,
    datasets: contract.datasets.map((dataset) => ({
      ...dataset,
      filters: [
        ...datasetAllowedFilters(dataset),
        ...dataset.dimensions
          .filter((dimension) => dimension.filterable)
          .map((dimension) => ({
            name: dimension.name,
            field: dimension.name,
            operators: defaultFilterOperators(dimension.type),
          })),
      ],
    })),
  }).contract;

// Datasets 0.28 takes the union of declared filters and filterable dimensions
// (RFC 0024), so the app stores only the filters the author or assistant declared.
describe("filters on an hq_saas-shaped contract with only drafted filter names", () => {
  it("filters every filterable dimension by its own name", () => {
    for (const [dataset, columns] of Object.entries(TABLES))
      for (const [column, type] of columns) {
        const filterable = !(NOT_FILTERABLE[dataset] ?? []).includes(column);
        // A drafted filter may narrow the operators (created_at: gte, lt); use one it allows.
        const operator = operatorFor(hqSaas, dataset, column);
        expect([dataset, column, accepts(hqSaas, dataset, column, SAMPLE[type], operator)]).toEqual(
          [dataset, column, filterable],
        );
      }
  });

  it("keeps the drafted names and the operators they declare", () => {
    expect(accepts(hqSaas, "tenants", "plan_filter", "pro")).toBe(true);
    expect(accepts(hqSaas, "tenants", "plan", "pro")).toBe(true);
    // plan_filter allows eq and in; naming the dimension cannot bypass that.
    expect(accepts(hqSaas, "tenants", "plan", "p%", "like")).toBe(false);
    expect(accepts(hqSaas, "tenants", "name", "A%", "like")).toBe(true);
    expect(accepts(hqSaas, "tenants", "name", undefined, "isNull")).toBe(false);
  });

  it("filters through relationships, such as excluding staff on events", () => {
    expect(accepts(hqSaas, "events", "user.is_internal", false)).toBe(true);
    expect(accepts(hqSaas, "events", "user.country", "DE")).toBe(true);
    expect(accepts(hqSaas, "events", "tenant.plan", "pro")).toBe(true);
    expect(accepts(hqSaas, "invoices", "tenant.region", "eu")).toBe(true);
    expect(accepts(hqSaas, "events", "tenant.plan_filter", "pro")).toBe(false);
  });

  it("adds no filters when the drafter edits the model", () => {
    const outcome = applyTool(
      "upsert_dimension",
      {
        dataset: "tenants",
        name: "region",
        column: "region",
        label: "Region",
        description: "Sales region.",
        filterable: true,
        groupable: true,
      },
      hqSaas,
      schema,
    );
    expect(outcome.isError).toBe(false);
    for (const dataset of hqSaas.datasets)
      expect(filtersOf(outcome.contract, dataset.name)).toEqual(datasetAllowedFilters(dataset));
    expect(gateSchemaReferences(outcome.contract, schema).issues).toEqual([]);
  });

  it("still accepts models published with generated filters", () => {
    const published = withGeneratedFilters(hqSaas);
    const tenants = datasetOf(published, "tenants");
    expect(
      isGeneratedFieldFilter(
        tenants,
        datasetAllowedFilters(tenants).find((f) => f.name === "plan")!,
      ),
    ).toBe(true);
    expect(isGeneratedFieldFilter(tenants, datasetAllowedFilters(tenants)[0]!)).toBe(false);
    expect(accepts(published, "tenants", "plan_filter", "pro")).toBe(true);
    expect(accepts(published, "events", "tenant_id", "x")).toBe(true);
    expect(accepts(published, "events", "user.is_internal", false)).toBe(true);
    expect(accepts(published, "events", "event_id", "x")).toBe(false);
    expect(gateSchemaReferences(published, schema).issues).toEqual([]);
  });
});

describe("filterNameOf", () => {
  const dimension = (
    dataset: ProtocolDeploymentContractAnyVersion["datasets"][number],
    name: string,
  ) => dataset.dimensions.find((item) => item.name === name)!;

  it("names the filter queries use, as Datasets takes the union", () => {
    const tenants = datasetOf(hqSaas, "tenants");
    expect(filterNameOf(tenants, dimension(tenants, "plan"))).toBe("plan");
    expect(filterNameOf(tenants, dimension(tenants, "name"))).toBe("name");
    const events = datasetOf(hqSaas, "events");
    expect(filterNameOf(events, dimension(events, "event_id"))).toBeNull();
  });

  it("does not claim a dimension's name when a declared filter with that name reads another field", () => {
    const tenants = datasetOf(hqSaas, "tenants");
    const claimed = {
      ...tenants,
      filters: datasetAllowedFilters(tenants).map((filter) =>
        filter.name === "region_filter"
          ? { ...filter, name: "plan" as typeof filter.name }
          : filter,
      ),
    } as typeof tenants;
    expect(filterNameOf(claimed, dimension(claimed, "plan"))).toBe("plan_filter");
    expect(filterNameOf(claimed, dimension(claimed, "region"))).toBe("region");
  });
});

describe("the drafter's filter tools", () => {
  it("names an upserted filter after its dimension and marks the dimension filterable", () => {
    const outcome = applyTool(
      "upsert_filter",
      {
        dataset: "events",
        name: "id_filter",
        dimension: "event_id",
        operators: ["eq", "in"],
        label: "Event",
        description: "One event.",
      },
      hqSaas,
      schema,
    );
    expect(outcome.isError).toBe(false);
    const events = datasetOf(outcome.contract, "events");
    expect(events.dimensions.find((item) => item.name === "event_id")?.filterable).toBe(true);
    expect(datasetAllowedFilters(events).filter((filter) => filter.field === "event_id")).toEqual([
      expect.objectContaining({ name: "event_id", operators: ["eq", "in"], label: "Event" }),
    ]);
    expect(accepts(outcome.contract, "events", "event_id", "x")).toBe(true);
  });

  it("turning Filterable off removes the dimension's filters; on adds none back", () => {
    const dimension = (filterable: boolean) => ({
      dataset: "tenants",
      name: "region",
      column: "region",
      label: "Region",
      description: "Sales region.",
      filterable,
      groupable: true,
    });
    const off = applyTool("upsert_dimension", dimension(false), hqSaas, schema);
    expect(off.isError).toBe(false);
    expect(filtersOf(off.contract, "tenants").some((filter) => filter.field === "region")).toBe(
      false,
    );
    expect(accepts(off.contract, "tenants", "region", "eu")).toBe(false);
    expect(accepts(off.contract, "users", "tenant.region", "eu")).toBe(false);
    const on = applyTool("upsert_dimension", dimension(true), off.contract, schema);
    expect(filtersOf(on.contract, "tenants").some((filter) => filter.field === "region")).toBe(
      false,
    );
    expect(accepts(on.contract, "tenants", "region", "eu", "like")).toBe(true);
  });

  it("renames and removes a dimension together with its own filter", () => {
    const declared = applyTool(
      "upsert_filter",
      {
        dataset: "tenants",
        dimension: "region",
        operators: ["eq"],
        label: "Region",
        description: "Sales region.",
      },
      hqSaas,
      schema,
    );
    // Its drafted region_filter folds into the filter named after it.
    expect(
      filtersOf(declared.contract, "tenants").filter((filter) => filter.field === "region"),
    ).toEqual([expect.objectContaining({ name: "region" })]);
    const renamed = applyTool(
      "upsert_dimension",
      {
        dataset: "tenants",
        name: "sales_region",
        original_name: "region",
        column: "region",
        label: "Region",
        description: "Sales region.",
        filterable: true,
        groupable: true,
      },
      declared.contract,
      schema,
    );
    expect(renamed.isError).toBe(false);
    expect(
      filtersOf(renamed.contract, "tenants").find((filter) => filter.field === "sales_region"),
    ).toEqual(expect.objectContaining({ name: "sales_region", label: "Region" }));
    const removed = applyTool(
      "remove_dimension",
      { dataset: "tenants", name: "sales_region" },
      renamed.contract,
      schema,
    );
    expect(removed.isError).toBe(false);
    expect(
      filtersOf(removed.contract, "tenants").some((filter) => filter.field === "sales_region"),
    ).toBe(false);
  });
});
