import { describe, expect, it } from "vitest";
import { dashboardFieldCatalog } from "./field-catalog";

const deployment = {
  datasets: [
    {
      name: "orders",
      description: "One row per order.",
      endpoint: { path: "/orders", tenant: { kind: "none" } },
      tenant: { kind: "none" },
      timeField: "createdAt",
      dimensions: [
        { name: "region", type: "string", label: "Region", groupable: true },
        { name: "createdAt", type: "timestamp", groupable: true },
        { name: "notes", type: "string", groupable: false },
      ],
      measures: [
        { name: "revenue", label: "Revenue", format: "currency", currency: "USD" },
        { name: "orders", aggregation: "count" },
      ],
      filters: [{ name: "region" }],
      relationships: [
        { name: "customer", target: "customers", queryable: true },
        { name: "tenantAccount", target: "accounts", queryable: true },
      ],
    },
    {
      name: "customers",
      endpoint: { path: "/customers", tenant: { kind: "none" } },
      tenant: { kind: "none" },
      dimensions: [
        {
          name: "segment",
          type: "string",
          label: "Segment",
          groupable: true,
          filterable: true,
        },
      ],
      measures: [{ name: "customerCount" }],
      filters: [],
      relationships: [],
    },
    {
      name: "accounts",
      endpoint: { path: "/accounts", tenant: { kind: "required" } },
      tenant: { kind: "required" },
      dimensions: [{ name: "plan", type: "string", groupable: true }],
      measures: [{ name: "seats" }],
      filters: [],
      relationships: [],
    },
    {
      name: "internal",
      tenant: { kind: "none" },
      dimensions: [{ name: "x", type: "string", groupable: true }],
      measures: [{ name: "y" }],
      filters: [],
      relationships: [],
    },
  ],
} as never;

describe("the tile editor's field catalog", () => {
  it("lists member-queryable datasets only: no tenant-scoped or endpoint-less ones", () => {
    const all = new Set(["orders", "customers", "accounts", "internal"]);
    expect(dashboardFieldCatalog(deployment, all, false).map((entry) => entry.dataset)).toEqual([
      "orders",
      "customers",
    ]);
    expect(
      dashboardFieldCatalog(deployment, new Set(["customers"]), false).map(
        (entry) => entry.dataset,
      ),
    ).toEqual(["customers"]);
  });

  it("adds tenant-scoped datasets for a member who reads across customers (decision 0022)", () => {
    const all = new Set(["orders", "customers", "accounts", "internal"]);
    expect(dashboardFieldCatalog(deployment, all, true).map((entry) => entry.dataset)).toEqual([
      "orders",
      "customers",
      "accounts",
    ]);
  });

  it("names measures with labels and formats, and groupable dimensions including one hop", () => {
    const [orders] = dashboardFieldCatalog(deployment, new Set(["orders", "customers"]), false);
    expect(orders).toEqual({
      dataset: "orders",
      label: "orders",
      description: "One row per order.",
      measures: [
        {
          name: "revenue",
          label: "Revenue",
          format: { kind: "currency", currency: "USD" },
        },
        { name: "orders", label: "orders", aggregation: "count" },
      ],
      dimensions: [
        { name: "region", label: "Region", type: "string", joined: false },
        { name: "createdAt", label: "createdAt", type: "timestamp", joined: false },
        { name: "customer.segment", label: "Segment (customer)", type: "string", joined: true },
      ],
      filters: ["region", "customer.segment"],
      timeField: true,
    });
  });

  it("joins only into datasets the member may query", () => {
    const [orders] = dashboardFieldCatalog(deployment, new Set(["orders"]), false);
    expect(orders!.dimensions.map((dimension) => dimension.name)).toEqual(["region", "createdAt"]);
    expect(orders!.filters).toEqual(["region"]);
    const [customers] = dashboardFieldCatalog(deployment, new Set(["customers"]), false);
    expect(customers!.timeField).toBe(false);
  });

  it("lists a contract 3 dataset's segments, and its time fields when it has alternates", () => {
    const v3 = (extra: object) =>
      ({
        datasets: [
          {
            name: "subscriptions",
            endpoint: { path: "/subscriptions", tenant: { kind: "none" } },
            tenant: { kind: "none" },
            timeField: "startedAt",
            dimensions: [
              { name: "plan", type: "string", groupable: true },
              { name: "startedAt", type: "timestamp", label: "Started", groupable: true },
              { name: "renewedAt", type: "timestamp", groupable: true },
            ],
            measures: [{ name: "subscriptions", aggregation: "count" }],
            allowedFilters: [],
            relationships: [],
            ...extra,
          },
        ],
      }) as never;
    const [entry] = dashboardFieldCatalog(
      v3({
        segments: [
          {
            name: "enterprise",
            label: "Enterprise",
            description: " Plans for 100+ seats. ",
            predicate: {},
          },
          { name: "trial", predicate: {} },
        ],
        alternateTimeFields: ["renewedAt"],
      }),
      new Set(["subscriptions"]),
      false,
    );
    expect(entry!.segments).toEqual([
      { name: "enterprise", label: "Enterprise", description: "Plans for 100+ seats." },
      { name: "trial", label: "trial" },
    ]);
    expect(entry!.timeKeys).toEqual([
      { name: "startedAt", label: "Started" },
      { name: "renewedAt", label: "renewedAt" },
    ]);
    // No segments, and only the time field: neither is listed.
    const [plain] = dashboardFieldCatalog(v3({}), new Set(["subscriptions"]), false);
    expect(plain).not.toHaveProperty("segments");
    expect(plain).not.toHaveProperty("timeKeys");
  });

  describe("measures through a relationship", () => {
    const column = (name: string, type = "string") => ({
      name,
      type,
      source: { kind: "column", column: name },
      groupable: true,
      filterable: true,
    });
    const base = (name: string, aggregation: string, extra: object = {}) => ({
      name,
      aggregation,
      field: "id",
      filters: [],
      ...extra,
    });
    const joins = {
      datasets: [
        {
          name: "orders",
          endpoint: { path: "/orders", tenant: { kind: "none" } },
          tenant: { kind: "none" },
          dimensions: [column("customerId")],
          measures: [base("revenue", "sum")],
          filters: [],
          relationships: [
            { name: "customer", kind: "belongsTo", target: "customers", queryable: true },
            { name: "profile", kind: "hasOne", target: "profiles", queryable: true },
            { name: "lines", kind: "hasMany", target: "lineItems", queryable: false },
            { name: "account", kind: "belongsTo", target: "accounts", queryable: true },
          ],
        },
        {
          name: "customers",
          endpoint: { path: "/customers", tenant: { kind: "none" } },
          tenant: { kind: "none" },
          dimensions: [
            column("id"),
            column("firstOrderAt", "timestamp"),
            { ...column("domain"), source: { kind: "sql-expression", sql: "lower(email)" } },
          ],
          measures: [
            base("lifetimeValue", "sum", { label: "Lifetime value" }),
            base("customerCount", "countDistinct", {
              label: "Customers",
              description: " Distinct buyers. ",
            }),
            base("firstOrder", "min", { field: "firstOrderAt" }),
            base("states", "merge", { stateFunction: "uniq" }),
            base("viaSql", "countDistinct", {
              sql: { kind: "sql-expression", sql: "uniq(id)" },
            }),
            base("domains", "countDistinct", { field: "domain" }),
            { kind: "derived", name: "perCustomer", uses: [], expression: {} },
          ],
          filters: [],
          relationships: [],
        },
        {
          name: "profiles",
          endpoint: { path: "/profiles", tenant: { kind: "none" } },
          tenant: { kind: "none" },
          dimensions: [column("id")],
          measures: [
            base("lifetimeValue", "sum", { label: "Lifetime value", currency: "USD" }),
            base("averageBasket", "avg"),
          ],
          filters: [],
          relationships: [],
        },
        {
          name: "lineItems",
          endpoint: { path: "/line-items", tenant: { kind: "none" } },
          tenant: { kind: "none" },
          dimensions: [column("sku")],
          measures: [base("skus", "countDistinct")],
          filters: [],
          relationships: [],
        },
        {
          name: "accounts",
          endpoint: { path: "/accounts", tenant: { kind: "required" } },
          tenant: { kind: "required", field: "tenantId" },
          dimensions: [column("plan")],
          measures: [base("accountCount", "countDistinct")],
          filters: [],
          relationships: [],
        },
      ],
    } as never;
    const all = new Set(["orders", "customers", "profiles", "lineItems", "accounts"]);
    const measuresOf = (catalog: ReturnType<typeof dashboardFieldCatalog>) =>
      catalog.find((entry) => entry.dataset === "orders")!.measures;

    it("lists them by default, now Published's data plane runs them", () => {
      expect(dashboardFieldCatalog(joins, all, false)).toEqual(
        dashboardFieldCatalog(joins, all, false, { joinedMeasures: true }),
      );
      expect(
        measuresOf(dashboardFieldCatalog(joins, all, false, { joinedMeasures: false })).map(
          (m) => m.name,
        ),
      ).toEqual(["revenue"]);
    });

    it("lists only what Core takes for the relationship's kind and the target measure", () => {
      const measures = measuresOf(
        dashboardFieldCatalog(joins, all, false, { joinedMeasures: true }),
      );
      expect(measures).toEqual([
        { name: "revenue", label: "revenue", aggregation: "sum" },
        // belongsTo: duplicate-insensitive aggregations only, not SQL-backed ones or those over SQL fields.
        {
          name: "customer.customerCount",
          label: "Customers (customer)",
          description: "Distinct buyers.",
          joined: true,
        },
        { name: "customer.firstOrder", label: "firstOrder (customer)", joined: true },
        // hasOne: any base aggregate, with the target's format.
        {
          name: "profile.lifetimeValue",
          label: "Lifetime value (profile)",
          format: { kind: "currency", currency: "USD" },
          joined: true,
        },
        { name: "profile.averageBasket", label: "averageBasket (profile)", joined: true },
        // Not through hasMany, and not into a tenant-scoped dataset this member can't query.
      ]);
    });

    it("joins into a tenant-scoped dataset for a member who reads across customers", () => {
      const names = measuresOf(
        dashboardFieldCatalog(joins, all, true, { joinedMeasures: true }),
      ).map((m) => m.name);
      expect(names).toContain("account.accountCount");
    });

    it("joins only into datasets the member may query", () => {
      const names = measuresOf(
        dashboardFieldCatalog(joins, new Set(["orders", "profiles"]), false, {
          joinedMeasures: true,
        }),
      ).map((m) => m.name);
      expect(names).toEqual(["revenue", "profile.lifetimeValue", "profile.averageBasket"]);
    });
  });

  it("gives an event dataset its event model, as chat's run_event_analysis reads it", () => {
    const events = {
      datasets: [
        {
          name: "activity",
          endpoint: { path: "/activity", tenant: { kind: "none" } },
          tenant: { kind: "none" },
          timeField: "occurredAt",
          events: { entity: "userId", event: "eventName" },
          dimensions: [
            { name: "userId", type: "string", groupable: true },
            { name: "eventName", type: "string", groupable: true },
            { name: "plan", type: "string", groupable: true },
            { name: "note", type: "string", groupable: true },
            { name: "occurredAt", type: "timestamp", groupable: true },
          ],
          measures: [],
          filters: [
            { name: "eventName", field: "eventName", operators: ["eq", "in"] },
            { name: "plan", field: "plan", operators: ["eq"] },
            { name: "userId", field: "userId", operators: ["eq"] },
          ],
          relationships: [],
        },
      ],
    } as never;
    const [activity] = dashboardFieldCatalog(events, new Set(["activity"]), false);
    expect(activity!.events).toEqual({
      entity: "userId",
      event: "eventName",
      time: "occurredAt",
      properties: ["eventName", "plan"],
    });
    const [orders] = dashboardFieldCatalog(deployment, new Set(["orders"]), false);
    expect(orders!.events).toBeUndefined();
  });
});
