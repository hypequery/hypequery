import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({ resolveProjectTarget: vi.fn() }));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: mocks.resolveProjectTarget,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({}));
vi.mock("@/lib/mcp/target-executor", () => ({}));
vi.mock("@/lib/operations/registry", () => ({ OPERATIONS: [] }));

import { defineOperation } from "@/lib/operations/define";
import { createConnectorExecutor } from "./executor";
import { toolName } from "./tools";

const actor = {
  userId: "user-id",
  organizationId: "organization-id",
  organizationSlug: "acme",
  role: "member",
  via: "bearer" as const,
};

const list = defineOperation({
  name: "projects.list",
  summary: "List the projects in your organisation.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/projects" },
  input: z.object({}),
  output: z.object({ projects: z.array(z.object({ slug: z.string() })) }),
  errors: [],
  handler: async () => ({ projects: [{ slug: "analytics" }] }),
});

const rollback = defineOperation({
  name: "releases.rollback",
  summary: "Make an earlier version live again.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/releases/rollback" },
  input: z.object({ project: z.string(), version: z.string() }),
  output: z.object({ live: z.string() }),
  errors: [],
  handler: async (_context, input) => ({ live: input.version }),
});

const target = {
  project: {
    id: "project-id",
    name: "Analytics",
    slug: "analytics",
    protocolName: "acme:analytics",
    endpointSlug: "acme-analytics",
    currentRevision: null,
  },
  target: { project: "acme:analytics", environment: "production" },
};

function executor(
  scopes: Parameters<typeof createConnectorExecutor>[0]["scopes"],
  dataCall = vi.fn(),
  as: typeof actor | (Omit<typeof actor, "via"> & { via: "management-token" }) = actor,
  /** The tools the project's own catalog lists. */
  projectTools: readonly string[] = [],
) {
  return createConnectorExecutor({
    request: new Request("https://cloud.hypequery.com/mcp", { method: "POST" }),
    actor: as,
    scopes,
    signal: new AbortController().signal,
    operations: [list, rollback] as never,
    dataExecutor: async (input) =>
      ({
        listTools: async () => ({ tools: projectTools.map((name) => ({ name })) }),
        callTool: (name: string, args: unknown) => dataCall(name, args, input),
      }) as never,
  });
}

describe("connector tools", () => {
  it("names tools from operations in snake case", () => {
    expect(toolName("projects.connectInfo")).toBe("projects_connect_info");
    expect(toolName("releases.rollback")).toBe("releases_rollback");
  });

  it("lists only what the granted scopes allow", async () => {
    const read = await executor(["data:read"]).listTools();
    expect(read.tools.map((tool) => tool.name)).toEqual([
      "projects_list",
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
      // `list_datasets` carries the business context and points here for the rest.
      "get_business_context",
    ]);

    const write = await executor(["manage:write"]).listTools();
    const tool = write.tools.find((entry) => entry.name === "releases_rollback");
    expect(tool?.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    expect(tool?.inputSchema.properties).toHaveProperty("project");
    expect(tool?.inputSchema.properties).toHaveProperty("confirm");
  });
});

describe("connector calls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveProjectTarget.mockResolvedValue({ status: "found", target });
  });

  it("runs an operation as the member and returns structured content", async () => {
    const result = await executor(["data:read"]).callTool("projects_list", {});

    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ projects: [{ slug: "analytics" }] });
  });

  it("returns the error envelope with its hint when an operation is refused", async () => {
    mocks.resolveProjectTarget.mockResolvedValue({ status: "not-found" });
    const result = await executor(["manage:write"]).callTool("releases_rollback", {
      project: "billing",
      version: "v1",
      confirm: true,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: "PROJECT_NOT_FOUND" } });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("Next: ") });
  });

  it("asks for confirmation before a destructive tool runs", async () => {
    const result = await executor(["manage:write"]).callTool("releases_rollback", {
      project: "analytics",
      version: "v1",
    });

    expect(result.structuredContent).toMatchObject({ error: { code: "CONFIRMATION_REQUIRED" } });
  });

  it("runs a data tool on the named project as the member, without the project argument", async () => {
    const dataCall = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "rows" }] });

    await executor(["data:read"], dataCall).callTool("query_dataset", {
      project: "analytics",
      dataset: "orders",
      measures: ["revenue"],
    });

    expect(mocks.resolveProjectTarget).toHaveBeenCalledWith("organization-id", "analytics");
    expect(dataCall).toHaveBeenCalledWith(
      "query_dataset",
      { dataset: "orders", measures: ["revenue"] },
      expect.objectContaining({
        principal: expect.objectContaining({
          projectId: "project-id",
          actor: { kind: "session", userId: "user-id" },
          principal: { subject: "user-id", roles: [], scopes: [] },
          // Decision 0022: the member's own Claude reads across customers.
          allCustomers: true,
        }),
      }),
    );
  });

  it("answers get_business_context from the named project's catalog", async () => {
    const context = { content: [{ type: "text", text: "context" }] };
    const dataCall = vi.fn().mockResolvedValue(context);

    const result = await executor(["data:read"], dataCall, actor, [
      "list_datasets",
      "get_business_context",
    ]).callTool("get_business_context", { project: "analytics" });

    expect(result).toBe(context);
    expect(dataCall).toHaveBeenCalledWith("get_business_context", {}, expect.anything());
  });

  it("says a project has no business context rather than that the tool is unknown", async () => {
    const dataCall = vi.fn();

    const result = await executor(["data:read"], dataCall, actor, ["list_datasets"]).callTool(
      "get_business_context",
      { project: "analytics" },
    );

    expect(dataCall).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: { code: "MCP_NOT_FOUND" } });
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('"analytics"') });
  });

  it("never reads across customers for a management token (decision 0022 §6)", async () => {
    const dataCall = vi.fn();
    await executor(["data:read"], dataCall, { ...actor, via: "management-token" }).callTool(
      "query_dataset",
      { project: "analytics", dataset: "orders", measures: ["revenue"] },
    );
    expect(dataCall.mock.calls[0]![2].principal.allCustomers).toBe(false);
  });

  it("names a missing or unknown project instead of guessing", async () => {
    const missing = await executor(["data:read"]).callTool("list_datasets", {});
    expect(missing.structuredContent).toMatchObject({ error: { code: "INVALID_INPUT" } });

    mocks.resolveProjectTarget.mockResolvedValue({ status: "not-found" });
    const unknown = await executor(["data:read"]).callTool("list_datasets", { project: "billing" });
    expect(unknown.structuredContent).toMatchObject({ error: { code: "PROJECT_NOT_FOUND" } });
  });

  it("hides operation tools the member's role can't use, whatever the scopes", async () => {
    const analyst = createConnectorExecutor({
      request: new Request("https://cloud.hypequery.com/mcp", { method: "POST" }),
      actor: { ...actor, role: "analyst" },
      scopes: ["data:read", "manage:read", "manage:write"],
      signal: new AbortController().signal,
      operations: [list, rollback] as never,
    });
    const names = (await analyst.listTools()).tools.map((tool) => tool.name);
    expect(names).not.toContain("releases_rollback");
    expect(names).not.toContain("projects_list");
    expect(names).toContain("query_dataset");
  });

  it("offers draft tools with the build scope to roles that may edit, and runs them on the project", async () => {
    const run = vi.fn().mockResolvedValue({ content: "Added measure revenue.", isError: false });
    const drafts = {
      tools: [{ name: "upsert_measure", inputSchema: { type: "object" as const } }],
      run,
    };
    const make = (role: string, scopes: Parameters<typeof createConnectorExecutor>[0]["scopes"]) =>
      createConnectorExecutor({
        request: new Request("https://cloud.hypequery.com/mcp", { method: "POST" }),
        actor: { ...actor, role },
        scopes,
        signal: new AbortController().signal,
        operations: [] as never,
        drafts,
      });

    expect(
      (await make("member", ["data:read"]).listTools()).tools.map((t) => t.name),
    ).not.toContain("upsert_measure");
    expect((await make("analyst", ["build"]).listTools()).tools.map((t) => t.name)).not.toContain(
      "upsert_measure",
    );
    const result = await make("member", ["build"]).callTool("upsert_measure", {
      project: "analytics",
      dataset: "orders",
    });
    expect(result.content[0]).toMatchObject({ text: "Added measure revenue." });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ name: "upsert_measure", args: { dataset: "orders" }, target }),
    );
  });

  it("refuses a tool the scopes don't include", async () => {
    const result = await executor(["data:read"]).callTool("releases_rollback", {});
    expect(result).toMatchObject({ isError: true });
  });

  it("links to the app's origin when the connector is served on its own host", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    const link = defineOperation({
      name: "connections.link",
      summary: "Get a link to the connection form.",
      scope: "organization",
      capability: "workspace:view",
      destructive: false,
      http: { method: "GET", path: "/link" },
      input: z.object({}),
      output: z.object({ url: z.string() }),
      errors: [],
      handler: async ({ origin }) => ({ url: new URL("/connect/token", origin).toString() }),
    });
    const result = await createConnectorExecutor({
      // That host serves the connector only: a link to it would be a 404.
      request: new Request("https://mcp.hypequery.com/mcp", { method: "POST" }),
      actor,
      scopes: ["manage:read"],
      signal: new AbortController().signal,
      operations: [link] as never,
    }).callTool("connections_link", {});
    vi.unstubAllEnvs();
    expect(result.structuredContent).toEqual({ url: "https://cloud.hypequery.com/connect/token" });
  });
});
