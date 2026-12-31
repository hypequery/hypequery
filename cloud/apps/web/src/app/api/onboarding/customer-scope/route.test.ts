import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  active: vi.fn(),
  shared: vi.fn(),
  tables: vi.fn(),
  managedBy: vi.fn(),
  confirm: vi.fn(),
  origin: vi.fn(),
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.origin }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/lib/customer-access/shared-datasets-store", () => ({
  readSharedDatasets: mocks.shared,
  confirmSharedDataset: mocks.confirm,
}));
vi.mock("@/lib/customer-access/project-tables-store", () => ({ readProjectTables: mocks.tables }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readManagedBy: mocks.managedBy }));

import { GET, POST } from "./route";

const url = "https://cloud.hypequery.com/api/onboarding/customer-scope";
const post = (body: unknown) =>
  new Request(url, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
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
  mocks.shared.mockResolvedValue(null);
  mocks.tables.mockResolvedValue(null);
  mocks.managedBy.mockResolvedValue("chat");
  mocks.origin.mockReturnValue(true);
});

describe("customer scope review", () => {
  it("reports nothing to review before a release is live", async () => {
    mocks.active.mockResolvedValue(null);
    expect(await (await GET(new Request(url))).json()).toEqual({
      live: false,
      codeManaged: false,
      datasets: [],
      unsettled: 0,
    });
  });

  it("flags a live dataset with a customer column and no tenant key", async () => {
    const response = await GET(new Request(url));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      live: true,
      unsettled: 1,
      datasets: [
        { dataset: "orders", candidate: "tenant_id" },
        { dataset: "regions", candidate: null },
      ],
    });
  });

  it("says whether the model ships from code, so the fix matches how it's built", async () => {
    expect(await (await GET(new Request(url))).json()).toMatchObject({ codeManaged: false });
    mocks.managedBy.mockResolvedValue("code");
    expect(await (await GET(new Request(url))).json()).toMatchObject({ codeManaged: true });
    expect(await (await POST(post({ dataset: "orders" }))).json()).toMatchObject({
      codeManaged: true,
    });
    expect(mocks.managedBy).toHaveBeenLastCalledWith("env");
  });

  it("records a flagged dataset as shared, for the column it was flagged by", async () => {
    mocks.shared.mockResolvedValueOnce(null).mockResolvedValueOnce({
      orders: { column: "tenant_id", by: "user-1", at: "now" },
    });
    const response = await POST(post({ dataset: "orders" }));
    expect(mocks.confirm).toHaveBeenCalledWith({
      projectId: "env",
      dataset: "orders",
      column: "tenant_id",
      userId: "user-1",
    });
    expect(await response.json()).toMatchObject({ unsettled: 0 });
  });

  it("flags and confirms a dataset whose table has a customer column it leaves out", async () => {
    mocks.active.mockResolvedValue({
      deployment: { datasets: [{ ...deployment.datasets[1]!, source: "regions" }] },
    });
    mocks.tables.mockResolvedValue({
      tables: [{ name: "regions", columns: [{ name: "code" }, { name: "tenant_id" }] }],
    });
    expect(await (await GET(new Request(url))).json()).toMatchObject({
      unsettled: 1,
      datasets: [{ dataset: "regions", candidate: "tenant_id" }],
    });
    expect((await POST(post({ dataset: "regions" }))).status).toBe(200);
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ dataset: "regions", column: "tenant_id" }),
    );
  });

  it("refuses datasets with nothing to confirm, and members who can't publish", async () => {
    expect((await POST(post({ dataset: "regions" }))).status).toBe(409);
    expect((await POST(post({ dataset: "missing" }))).status).toBe(409);
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
      session: { user: { id: "user-2" } },
    });
    expect((await POST(post({ dataset: "orders" }))).status).toBe(403);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("refuses cross-site confirmations and requests without an organisation", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await POST(post({ dataset: "orders" }))).status).toBe(403);
    expect(mocks.context).not.toHaveBeenCalled();
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await GET(new Request(url))).status).toBe(401);
    expect((await POST(post({ dataset: "orders" }))).status).toBe(401);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});
