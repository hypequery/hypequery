import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  sameOrigin: vi.fn(),
  list: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.sameOrigin }));
vi.mock("@/lib/project-connection/connection-service", () => ({
  listProjectDatabases: mocks.list,
  saveProjectDatabases: mocks.save,
}));

import { GET, PUT } from "./route";

const admin = {
  organization: { id: "org" },
  session: { user: { id: "u" } },
  membership: { role: "admin" },
};
const put = (body: unknown) =>
  PUT(
    new Request("http://localhost/api/clickhouse/connection/databases", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  );

describe("changing a saved connection's databases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue(admin);
    mocks.target.mockResolvedValue({ project: { id: "p" } });
    mocks.sameOrigin.mockReturnValue(true);
  });

  it("lists the databases with the stored credential, for owners and admins only", async () => {
    mocks.list.mockResolvedValue({
      status: "ok",
      listing: { databases: [{ name: "app", tables: 3 }], currentDatabase: "app" },
    });
    const response = await GET(new Request("http://localhost/api/clickhouse/connection/databases"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      databases: [{ name: "app", tables: 3 }],
      currentDatabase: "app",
    });
    mocks.context.mockResolvedValue({ ...admin, membership: { role: "analyst" } });
    expect((await GET(new Request("http://localhost/x"))).status).toBe(403);
    expect(mocks.list).toHaveBeenCalledTimes(1);
  });

  it("saves a selection, and answers the service's refusals with their status", async () => {
    mocks.save.mockResolvedValue({
      status: "saved",
      connection: { database: "app", databases: ["app", "events"] },
    });
    expect((await put({ database: "app", databases: ["app", "events"] })).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      { organizationId: "org", userId: "u", target: { project: { id: "p" } } },
      { database: "app", databases: ["app", "events"] },
    );
    mocks.save.mockResolvedValue({ status: "default-database-locked", message: "locked" });
    expect((await put({ database: "other", databases: ["other"] })).status).toBe(409);
    expect((await put({ database: "", databases: [] })).status).toBe(400);
    mocks.sameOrigin.mockReturnValue(false);
    expect((await put({ database: "app", databases: ["app"] })).status).toBe(403);
  });
});
