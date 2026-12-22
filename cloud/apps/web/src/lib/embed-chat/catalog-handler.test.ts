import { describe, expect, it, vi } from "vitest";
import { handleEmbedCatalogRequest } from "./catalog-handler";

// A refusal is recorded in the project's request log; not under test here.
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({
  recordAccessRefusal: vi.fn(),
  refusalPath: () => "/embed",
}));

const TARGET = { project: "acme-analytics", environment: "production" };

const dimension = (name: string, type = "string", extra: { label?: string } = {}) => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
  ...extra,
});
const deployment = {
  datasets: [
    {
      name: "shipments",
      description: "Shipments",
      endpoint: { path: "/api/shipments" },
      timeField: "shipped_at",
      dimensions: [
        dimension("carrier", "string", { label: "Carrier" }),
        dimension("shipped_at", "timestamp"),
        dimension("cost_center"),
      ],
      measures: [
        {
          name: "revenue",
          aggregation: "sum",
          field: "amount",
          filters: [],
          label: "Revenue",
          format: "currency",
          currency: "USD",
        },
        { name: "avg_days", aggregation: "avg", field: "days", filters: [] },
      ],
      filters: [{ name: "carrier", field: "carrier", operators: ["eq", "in"] }],
      relationships: [],
    },
    { name: "invoices", description: "Invoices", dimensions: [], measures: [], filters: [] },
  ],
};

function call(overrides: Record<string, unknown> = {}) {
  return handleEmbedCatalogRequest(
    new Request("https://acme.hypequery.app/embed/catalog"),
    TARGET,
    {
      authenticate: async () =>
        ({
          ok: true,
          credential: { projectId: "project-1" },
          principal: { roles: [], scopes: [] },
          permissionSet: {
            id: "ps-1",
            datasets: { shipments: { dimensions: ["carrier", "shipped_at"], measures: "*" } },
          },
        }) as never,
      readContract: async () => ({ deployment }) as never,
      readPermissionSet: async () => ({
        starterPrompts: ["Revenue by carrier"],
        allowExport: false,
        showQuery: true,
      }),
      ...overrides,
    },
  );
}

vi.mock("./catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./catalog")>()),
  // The projection is tested in catalog.test.ts; here, its output is shaped for the SDK.
  embedChatCatalog: (_deployment: unknown, _principal: unknown, permission: never) => ({
    datasets: Object.keys(permission).map((name) => {
      const source = deployment.datasets.find((dataset) => dataset.name === name)!;
      return {
        name,
        description: source.description,
        timeDimension: "shipped_at",
        dimensions: source.dimensions
          .filter((field) => field.name !== "cost_center")
          .map(({ name, type, label, filterable, groupable }) => ({
            name,
            type,
            label,
            filterable,
            groupable,
          })),
        measures: source.measures.map(({ name, label }) => ({ name, label })),
        filters: source.filters.map(({ name, operators }) => ({ name, type: "string", operators })),
      };
    }),
  }),
}));

describe("embed catalog", () => {
  it("lists the permitted datasets' fields with labels, formats and the set's switches", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.permissions).toEqual({
      starterPrompts: ["Revenue by carrier"],
      allowExport: false,
      showQuery: true,
    });
    expect(body.datasets.map((dataset: { name: string }) => dataset.name)).toEqual(["shipments"]);
    const [shipments] = body.datasets;
    expect(shipments.dimensions).toEqual([
      {
        name: "carrier",
        label: "Carrier",
        type: "string",
        groupable: true,
        filterable: true,
        time: false,
      },
      { name: "shipped_at", type: "timestamp", groupable: true, filterable: true, time: true },
    ]);
    expect(shipments.measures).toEqual([
      {
        name: "revenue",
        label: "Revenue",
        format: { kind: "currency", currency: "USD" },
        additive: true,
      },
      { name: "avg_days", additive: false },
    ]);
    expect(shipments.filters).toEqual([
      { name: "carrier", type: "string", operators: ["eq", "in"] },
    ]);
  });

  it("offers the dashboard's fields and filters for the permitted datasets and fields only", async () => {
    const body = await (await call()).json();
    expect(Object.keys(body)).toEqual(["datasets", "dashboard", "permissions"]);
    const { fields, filters } = body.dashboard;
    expect(fields.map((entry: { dataset: string }) => entry.dataset)).toEqual(["shipments"]);
    expect(filters.map((entry: { dataset: string }) => entry.dataset)).toEqual(["shipments"]);
    const [shipments] = fields;
    expect(shipments.dimensions.map((field: { name: string }) => field.name)).toEqual([
      "carrier",
      "shipped_at",
    ]);
    expect(shipments.measures.map((field: { name: string }) => field.name)).toEqual([
      "revenue",
      "avg_days",
    ]);
    expect(shipments.filters).toEqual(["carrier", "shipped_at"]);
    const [shipmentFilters] = filters;
    expect(shipmentFilters.filters.map((filter: { name: string }) => filter.name)).toEqual([
      "carrier",
      "shipped_at",
    ]);
    expect(shipmentFilters.dateFilter).toBe("shipped_at");
    // The hidden field and the dataset outside the set are absent, not marked.
    expect(JSON.stringify(body.dashboard)).not.toContain("cost_center");
    expect(JSON.stringify(body.dashboard)).not.toContain("invoices");
  });

  it("is empty without a published release, and refused without a token", async () => {
    const empty = await call({ readContract: async () => undefined });
    const emptyBody = await empty.json();
    expect(emptyBody.datasets).toEqual([]);
    expect(emptyBody.dashboard).toEqual({ fields: [], filters: [] });
    const refused = await call({
      authenticate: async () => ({ ok: false, reason: "unauthenticated" }),
    });
    expect(refused.status).toBe(401);
  });

  it("refuses a token whose permission set is gone", async () => {
    expect((await call({ readPermissionSet: async () => null })).status).toBe(403);
  });
});
