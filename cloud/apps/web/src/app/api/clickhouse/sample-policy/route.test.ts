import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
  creds: vi.fn(),
  discover: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/clickhouse/sample-policy-store", () => ({
  readSamplePolicy: mocks.read,
  saveSamplePolicy: mocks.save,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.creds,
}));
vi.mock("@hypequery/onboard-engine/introspection", () => ({ discoverSchema: mocks.discover }));
import { GET, PATCH, POST } from "./route";
const request = (method: string, body?: unknown, origin = "https://cloud.hypequery.com") =>
  new Request("https://cloud.hypequery.com/api/clickhouse/sample-policy?projectId=other", {
    method,
    headers: { origin },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
describe("project assistant sample policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      session: { user: { id: "user" } },
      membership: { role: "admin" },
    });
    mocks.target.mockResolvedValue({
      project: { id: "owned-project" },
      target: { project: "owned", environment: "production" },
    });
    mocks.read.mockResolvedValue({ mode: "detected", overrides: [] });
  });
  afterEach(() => vi.unstubAllEnvs());
  it("scopes load/save to the authenticated org's target, ignoring caller project IDs", async () => {
    expect((await GET(request("GET"))).status).toBe(200);
    expect(mocks.read).toHaveBeenCalledWith("owned-project");
    expect((await PATCH(request("PATCH", { mode: "none", overrides: [] }))).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("owned-project", { mode: "none", overrides: [] });
    expect(mocks.target.mock.calls[0]![0]).toBe("org");
  });
  it("requires same origin and admin membership for changes and previews", async () => {
    expect(
      (await PATCH(request("PATCH", { mode: "all", overrides: [] }, "https://evil.example")))
        .status,
    ).toBe(403);
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      session: { user: { id: "user" } },
      membership: { role: "member" },
    });
    expect((await POST(request("POST"))).status).toBe(403);
    mocks.context.mockResolvedValue(null);
    expect((await GET(request("GET"))).status).toBe(401);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.creds).not.toHaveBeenCalled();
  });
  it("lets developers read the effective policy without granting mutation rights", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      session: { user: { id: "user" } },
      membership: { role: "member" },
    });
    expect(await (await GET(request("GET"))).json()).toMatchObject({
      canManage: false,
      policy: { mode: "detected" },
    });
    expect((await PATCH(request("PATCH", { mode: "all", overrides: [] }))).status).toBe(403);
  });
  it("rejects extra fields and invalid modes", async () => {
    expect(
      (await PATCH(request("PATCH", { mode: "all", overrides: [], projectId: "victim" }))).status,
    ).toBe(400);
    expect((await PATCH(request("PATCH", { mode: "unknown", overrides: [] }))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("shows the customer's unmasked samples with proposed detection, without calling a provider", async () => {
    mocks.creds.mockResolvedValue({ host: "saved" });
    mocks.discover.mockResolvedValue({
      tables: [
        {
          name: "events",
          columns: [
            { name: "properties", stats: { patterns: ["email"], samples: ["alice@example.com"] } },
          ],
        },
      ],
      truncated: false,
    });
    const response = await POST(request("POST"));
    expect(await response.json()).toMatchObject({
      columns: [
        { table: "events", column: "properties", detected: true, samples: ["alice@example.com"] },
      ],
    });
  });
});
