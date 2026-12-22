import { describe, expect, it, vi } from "vitest";
import { handleEmbedQueryRequest } from "./query-handler";

// A refusal is recorded in the project's request log; not under test here.
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({
  recordAccessRefusal: vi.fn(),
  refusalPath: () => "/embed",
}));

const TARGET = { project: "acme-analytics", environment: "production" };
const deployment = {
  datasets: [
    { name: "shipments", endpoint: { path: "/api/shipments" } },
    { name: "invoices", endpoint: { path: "/api/invoices" } },
  ],
};

function call(body: unknown, overrides: Record<string, unknown> = {}) {
  const runQuery = vi.fn(async () => Response.json({ data: [{ shipments: 3 }] }));
  const response = handleEmbedQueryRequest(
    new Request("https://acme.hypequery.app/embed/query", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    TARGET,
    {
      authenticate: async () =>
        ({
          ok: true,
          permissionSet: { datasets: { shipments: { dimensions: "*", measures: "*" } } },
        }) as never,
      readContract: async () => ({ deployment }) as never,
      runQuery,
      ...overrides,
    },
  );
  return { response, runQuery };
}

describe("embed query by dataset name", () => {
  it("runs the dataset's endpoint through the gateway as the end user", async () => {
    const { response, runQuery } = call({
      dataset: "shipments",
      query: { measures: ["shipments"] },
    });
    expect((await response).status).toBe(200);
    expect(runQuery).toHaveBeenCalledWith(expect.any(Request), TARGET, "/api/shipments", {
      measures: ["shipments"],
    });
  });

  it("answers a dataset outside the permission set like a missing one", async () => {
    for (const dataset of ["invoices", "nothing"]) {
      const { response, runQuery } = call({ dataset, query: { measures: ["x"] } });
      expect((await response).status).toBe(404);
      expect(runQuery).not.toHaveBeenCalled();
    }
  });

  it("refuses malformed queries and missing tokens", async () => {
    expect((await call({ dataset: "shipments", query: { sql: "SELECT 1" } }).response).status).toBe(
      400,
    );
    expect(
      (
        await call(
          { dataset: "shipments", query: { measures: ["x"] } },
          { authenticate: async () => ({ ok: false, reason: "unauthenticated" }) },
        ).response
      ).status,
    ).toBe(401);
  });
});
