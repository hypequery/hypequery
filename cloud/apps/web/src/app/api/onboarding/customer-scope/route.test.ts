import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  active: vi.fn(),
  tables: vi.fn(),
  seesEvery: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/lib/customer-access/project-tables-store", () => ({ readProjectTables: mocks.tables }));

vi.mock("@/lib/dataset-access/member", () => ({
  NEEDS_EVERY_DATASET: "Some datasets are closed to you.",
  seesEveryDataset: mocks.seesEvery,
}));

import { GET } from "./route";

const url = "https://cloud.hypequery.com/api/onboarding/customer-scope";
const deployment = {
  datasets: [
    {
      name: "orders",
      tenant: { kind: "not-required" },
      dimensions: [
        { name: "tenant_id", type: "string", source: { kind: "column", column: "tenant_id" } },
      ],
      measures: [],
      filters: [],
      endpoint: { tenant: { kind: "not-required" } },
    },
    {
      name: "regions",
      tenant: { kind: "not-required" },
      dimensions: [{ name: "code", type: "string", source: { kind: "column", column: "code" } }],
      measures: [],
      filters: [],
      endpoint: { tenant: { kind: "not-required" } },
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role: "admin" },
    session: { user: { id: "user-1" } },
  });
  mocks.target.mockResolvedValue({
    project: { id: "env" },
    target: { project: "acme:analytics", environment: "production" },
  });
  mocks.active.mockResolvedValue({ deployment });
  mocks.tables.mockResolvedValue(null);
  mocks.seesEvery.mockResolvedValue(true);
});

describe("customer scope review", () => {
  it("reports nothing to review before a release is live", async () => {
    mocks.active.mockResolvedValue(null);
    expect(await (await GET(new Request(url))).json()).toEqual({
      datasets: [],
    });
  });

  it("flags a live dataset with a customer column and no tenant key", async () => {
    const response = await GET(new Request(url));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      datasets: [
        { dataset: "orders", candidate: "tenant_id" },
        { dataset: "regions", candidate: null },
      ],
    });
  });

  it("flags a dataset whose table has a customer column it leaves out", async () => {
    mocks.active.mockResolvedValue({
      deployment: { datasets: [{ ...deployment.datasets[1]!, source: "regions" }] },
    });
    mocks.tables.mockResolvedValue({
      tables: [{ name: "regions", columns: [{ name: "code" }, { name: "tenant_id" }] }],
    });
    expect(await (await GET(new Request(url))).json()).toMatchObject({
      datasets: [{ dataset: "regions", candidate: "tenant_id" }],
    });
  });

  it("names no dataset to a member with some closed to them", async () => {
    mocks.seesEvery.mockResolvedValue(false);
    const response = await GET(new Request(url));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("orders");
    expect(mocks.seesEvery).toHaveBeenCalledWith("env", "user-1");
    expect(mocks.active).not.toHaveBeenCalled();
  });

  it("refuses requests without an organisation, or from a role that can't look", async () => {
    mocks.context.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "unknown" },
    });
    expect((await GET(new Request(url))).status).toBe(403);
    expect(mocks.active).not.toHaveBeenCalled();
  });
});
