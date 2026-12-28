import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  context: vi.fn(),
  link: vi.fn(),
  test: vi.fn(),
  capabilities: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/clickhouse/connection-link-access", () => ({
  authorizeConnectionLink: mocks.link,
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  testClickHouseConnection: mocks.test,
  hostNotAllowed: (error: Error) => error.message === "Not allowed here.",
  ClickHouseConnectionError: class extends Error {
    constructor(
      message: string,
      readonly exceptionCode?: number,
    ) {
      super(message);
    }
  },
  queryClickHouse: vi.fn(),
}));
vi.mock("@hypequery/onboard-engine/connection-capabilities", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/connection-capabilities")>()),
  checkConnectionCapabilities: mocks.capabilities,
}));
vi.mock("@hypequery/onboard-engine/databases", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/databases")>()),
  listClickHouseDatabases: mocks.list,
}));
import { POST } from "./route";
import { parseAccessProfile } from "@hypequery/onboard-engine/access-profile";
import { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
const input = {
  host: "https://db.clickhouse.cloud",
  database: "analytics",
  username: "reader",
  password: "secret",
};
function request(
  checkQueryLog?: unknown,
  overrides: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return new Request("https://cloud.example/api/clickhouse/test", {
    method: "POST",
    headers: { origin: "https://cloud.example", ...headers },
    body: JSON.stringify({ ...input, checkQueryLog, ...overrides }),
  });
}
const member = (role: string) => ({ membership: { role }, organization: { id: "org" } });
describe("connection test capabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example");
    mocks.session.mockResolvedValue({ user: { id: "user" } });
    mocks.context.mockResolvedValue(member("member"));
    mocks.link.mockResolvedValue({ status: "ok" });
    mocks.test.mockResolvedValue(
      parseAccessProfile("2\ttrue\ttrue\t30\tthrow\t4\t1000000\t10000\t1000000\tthrow"),
    );
    mocks.capabilities.mockResolvedValue([]);
    mocks.list.mockResolvedValue({
      databases: [
        { name: "analytics", tables: 12 },
        { name: "crm", tables: 3 },
      ],
      currentDatabase: "analytics",
      truncated: false,
    });
  });
  // Security assessment 2026-12: the session cookie is SameSite=Lax, but any
  // same-site page (another *.hypequery.com host) could still make the app dial
  // a host of its choosing as the signed-in member. Mutating siblings check
  // the origin; this route didn't.
  it("refuses a request from another origin before dialling anything", async () => {
    for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }]) {
      const response = await POST(request(undefined, {}, headers));
      expect(response.status).toBe(403);
    }
    const noOrigin = new Request("https://cloud.example/api/clickhouse/test", {
      method: "POST",
      body: JSON.stringify(input),
    });
    expect((await POST(noOrigin)).status).toBe(403);
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it.each([undefined, false, "true", true])(
    "only opts into checking query-log permission for literal true: %s",
    async (optIn) => {
      const response = await POST(request(optIn));
      expect(response.status).toBe(200);
      expect(mocks.capabilities).toHaveBeenCalledWith(
        input,
        expect.any(Function),
        expect.any(Object),
        {
          includeQueryLog: optIn === true,
        },
      );
      expect(JSON.stringify(await response.json())).not.toContain("secret");
    },
  );
  it("tests without a database and lists the databases the user can see", async () => {
    const response = await POST(request(undefined, { database: "", databases: ["crm"] }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.databases).toEqual([
      { name: "analytics", tables: 12 },
      { name: "crm", tables: 3 },
    ]);
    expect(body.currentDatabase).toBe("analytics");
    // No default chosen: nothing is checked per database yet.
    const tested = mocks.capabilities.mock.calls[0]![0];
    expect(tested).toMatchObject({ database: "" });
    expect(tested.databases).toBeUndefined();
  });
  it("accepts a body with no database field at all", async () => {
    const withoutDatabase: Partial<typeof input> = { ...input };
    delete withoutDatabase.database;
    const response = await POST(
      new Request("https://cloud.example/api/clickhouse/test", {
        method: "POST",
        headers: { origin: "https://cloud.example" },
        body: JSON.stringify(withoutDatabase),
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.test.mock.calls[0]![0].database).toBe("");
  });
  it("checks the chosen databases", async () => {
    const response = await POST(request(undefined, { databases: ["crm"] }));
    expect(response.status).toBe(200);
    expect(mocks.capabilities.mock.calls[0]![0]).toMatchObject({
      database: "analytics",
      databases: ["crm"],
    });
  });
  it("lists the databases when the chosen default isn't on the server", async () => {
    mocks.test.mockRejectedValueOnce(
      new ClickHouseConnectionError("Database analytics does not exist.", 81),
    );
    const response = await POST(request(undefined, { databases: ["analytics", "crm"] }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.missingDatabase).toBe("analytics");
    expect(body.databases).toHaveLength(2);
    expect(mocks.test.mock.calls[1]![0]).toMatchObject({ database: "" });
    // Nothing is checked against a database that isn't there.
    expect(mocks.capabilities.mock.calls[0]![0].databases).toBeUndefined();
  });
  it("reports any other failure without trying again", async () => {
    mocks.test.mockRejectedValue(new ClickHouseConnectionError("Wrong password.", 516));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(mocks.test).toHaveBeenCalledTimes(1);
  });
  it("refuses a system database", async () => {
    const response = await POST(request(undefined, { databases: ["system"] }));
    expect(response.status).toBe(400);
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it("still answers when the databases can't be listed", async () => {
    mocks.list.mockRejectedValue(new ClickHouseConnectionError("Not enough privileges."));
    const response = await POST(request());
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      databases: [],
      databasesError: "Not enough privileges.",
    });
  });
  it("returns safe copyable port and network guidance when the connection fails", async () => {
    mocks.test.mockRejectedValue(new ClickHouseConnectionError("Connection was refused."));
    const response = await POST(request());
    const body = await response.json();
    expect(response.status).toBe(502);
    expect(body.fixes[0].copy).toBe("https://db.clickhouse.cloud:8443/");
    expect(mocks.capabilities).not.toHaveBeenCalled();
  });
  it("gives no advice about ClickHouse when this instance refused to dial it", async () => {
    mocks.test.mockRejectedValue(new ClickHouseConnectionError("Not allowed here."));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Not allowed here." });
  });
  it("does not probe without a selected organisation", async () => {
    mocks.context.mockResolvedValue(null);
    expect((await POST(request(true))).status).toBe(401);
    expect(mocks.test).not.toHaveBeenCalled();
  });
  it("needs a role that sees the workspace: an Analyst can't make the app dial a host", async () => {
    mocks.context.mockResolvedValue(member("analyst"));
    expect((await POST(request())).status).toBe(403);
    expect(mocks.test).not.toHaveBeenCalled();
    for (const role of ["owner", "admin", "member"]) {
      mocks.context.mockResolvedValue(member(role));
      expect((await POST(request())).status, role).toBe(200);
    }
  });
  describe("from a one-time connect link", () => {
    const viaLink = () => request(undefined, {}, { "x-hypequery-connect-link": "hqcl_token" });
    it("is authorised by the link, whatever organisation is selected", async () => {
      mocks.context.mockResolvedValue(member("analyst"));
      expect((await POST(viaLink())).status).toBe(200);
      expect(mocks.link).toHaveBeenCalledWith("hqcl_token", "user");
    });
    it("refuses an expired link, one for someone else, and no session", async () => {
      mocks.link.mockResolvedValue({ status: "invalid" });
      expect((await POST(viaLink())).status).toBe(410);
      mocks.link.mockResolvedValue({ status: "forbidden" });
      expect((await POST(viaLink())).status).toBe(403);
      mocks.session.mockResolvedValue(null);
      expect((await POST(viaLink())).status).toBe(401);
      expect(mocks.test).not.toHaveBeenCalled();
    });
  });
});
