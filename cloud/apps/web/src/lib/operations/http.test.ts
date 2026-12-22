import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  resolveProjectTarget: vi.fn(),
  isSameOriginRequest: vi.fn(),
  authenticateManagementToken: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: mocks.resolveProjectTarget,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/management-tokens/store", () => ({
  authenticateManagementToken: mocks.authenticateManagementToken,
}));
vi.mock("./registry", async () => {
  const { matchOperationPath } = await import("./path-match");
  return {
    OPERATIONS: [],
    findOperation: (
      method: string,
      segments: string[],
      operations: { http: { method: string; path: string } }[],
    ) => {
      for (const operation of operations) {
        if (operation.http.method !== method) continue;
        const params = matchOperationPath(operation.http.path, segments);
        if (params) return { operation, params };
      }
      return null;
    },
  };
});

import { defineOperation } from "./define";
import { handleOperationRequest } from "./http";

const list = defineOperation({
  name: "things.list",
  summary: "List things.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/things" },
  input: z.object({ limit: z.coerce.number().int().max(10).optional() }),
  output: z.object({ things: z.array(z.string()) }),
  errors: [],
  handler: async () => ({ things: ["a"], secret: "never returned" }) as never,
});

const remove = defineOperation({
  name: "things.remove",
  summary: "Remove a thing from the project.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "POST", path: "/projects/{project}/things/remove" },
  input: z.object({ project: z.string(), confirm: z.boolean().optional() }),
  output: z.object({ removed: z.string() }),
  errors: [],
  handler: async ({ project }) => ({ removed: project.project.slug }),
});

const revoke = defineOperation({
  name: "things.revoke",
  summary: "Revoke a thing.",
  scope: "project",
  capability: "deployment:publish",
  destructive: true,
  http: { method: "DELETE", path: "/projects/{project}/things/{thing}" },
  input: z.object({ project: z.string(), thing: z.string() }),
  output: z.object({ revoked: z.string() }),
  errors: [],
  handler: async (_context, input) => ({ revoked: input.thing }),
});

const create = defineOperation({
  name: "things.create",
  summary: "Create an organisation thing.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "POST", path: "/things" },
  input: z.object({}),
  output: z.object({ created: z.literal(true) }),
  errors: [],
  handler: async () => ({ created: true as const }),
});

const link = defineOperation({
  name: "things.link",
  summary: "Link to a thing in the app.",
  scope: "organization",
  capability: "workspace:view",
  destructive: false,
  http: { method: "GET", path: "/things/link" },
  input: z.object({}),
  output: z.object({ url: z.string() }),
  errors: [],
  handler: async ({ origin }) => ({ url: new URL("/things", origin).toString() }),
});

const operations = [list, remove, revoke, create, link] as never;

function request(path: string, init: RequestInit = {}) {
  return new Request(`https://cloud.hypequery.com/v1${path}`, init);
}

async function envelope(response: Response) {
  return ((await response.json()) as { error: Record<string, unknown> }).error;
}

describe("handleOperationRequest", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(false);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "member" },
    });
    mocks.resolveProjectTarget.mockResolvedValue({
      status: "found",
      target: { project: { slug: "analytics" } },
    });
  });

  it("returns only what the output schema declares, with a request id", async () => {
    const response = await handleOperationRequest(request("/things"), ["things"], operations);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ things: ["a"] });
    expect(response.headers.get("x-hypequery-request-id")).toMatch(/^req_[0-9a-f]{32}$/);
  });

  it("builds URLs on the configured origin, not the address a proxy forwarded to", async () => {
    const forwarded = () =>
      handleOperationRequest(
        new Request("http://10.0.0.7:3000/v1/things/link"),
        ["things", "link"],
        operations,
      );
    vi.stubEnv("BETTER_AUTH_URL", "https://analytics.example.com");
    expect(await (await forwarded()).json()).toEqual({
      url: "https://analytics.example.com/things",
    });

    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(await (await forwarded()).json()).toEqual({ url: "http://10.0.0.7:3000/things" });
  });

  it("stops reading a body at the limit instead of taking all of it", async () => {
    mocks.isSameOriginRequest.mockReturnValue(true);
    let sent = 0;
    const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const response = await handleOperationRequest(
      request("/things", { method: "POST", body, duplex: "half" } as RequestInit),
      ["things"],
      operations,
    );
    expect(response.status).toBe(400);
    expect(await envelope(response)).toMatchObject({
      code: "INVALID_INPUT",
      message: "The request body is too large.",
    });
    expect(sent).toBeLessThan(10);
  });

  it("answers an unknown route with the envelope, a hint and a docs link", async () => {
    const response = await handleOperationRequest(request("/nothing"), ["nothing"], operations);

    expect(response.status).toBe(404);
    expect(await envelope(response)).toMatchObject({
      code: "OPERATION_NOT_FOUND",
      category: "correctable_input",
      correctable: true,
      docsUrl: "https://hypequery.com/docs/errors/operation-not-found",
      hint: expect.any(String),
      requestId: expect.stringMatching(/^req_/),
    });
  });

  it("refuses a caller with no member session", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);

    const response = await handleOperationRequest(request("/things"), ["things"], operations);

    expect(response.status).toBe(401);
    expect((await envelope(response)).code).toBe("UNAUTHENTICATED");
  });

  it("refuses a role without the operation's capability", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "analyst" },
    });

    const response = await handleOperationRequest(request("/things"), ["things"], operations);

    expect(response.status).toBe(403);
    expect((await envelope(response)).code).toBe("FORBIDDEN");
  });

  it("names each invalid field", async () => {
    const response = await handleOperationRequest(
      request("/things?limit=99"),
      ["things"],
      operations,
    );

    expect(response.status).toBe(400);
    expect(await envelope(response)).toMatchObject({
      code: "INVALID_INPUT",
      issues: [{ path: "limit", message: expect.any(String) }],
    });
  });

  it("refuses a cookie-authenticated change from another origin", async () => {
    const response = await handleOperationRequest(
      request("/projects/analytics/things/remove", { method: "POST", body: "{}" }),
      ["projects", "analytics", "things", "remove"],
      operations,
    );

    expect((await envelope(response)).code).toBe("INVALID_REQUEST_ORIGIN");
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("asks for confirmation before a destructive change, then runs it", async () => {
    const init = (body: unknown) => ({
      method: "POST",
      headers: { authorization: "Bearer session-token" },
      body: JSON.stringify(body),
    });
    const segments = ["projects", "analytics", "things", "remove"];

    const unconfirmed = await handleOperationRequest(
      request("/projects/analytics/things/remove", init({})),
      segments,
      operations,
    );
    expect(unconfirmed.status).toBe(409);
    expect((await envelope(unconfirmed)).code).toBe("CONFIRMATION_REQUIRED");

    const confirmed = await handleOperationRequest(
      request("/projects/analytics/things/remove", init({ confirm: true })),
      segments,
      operations,
    );
    expect(await confirmed.json()).toEqual({ removed: "analytics" });
    expect(mocks.resolveProjectTarget).toHaveBeenCalledWith("organization-id", "analytics");
  });

  it("accepts confirm=true in the query string of a destructive DELETE", async () => {
    const init = { method: "DELETE", headers: { authorization: "Bearer t" } };
    const segments = ["projects", "analytics", "things", "old"];

    const unconfirmed = await handleOperationRequest(
      request("/projects/analytics/things/old", init),
      segments,
      operations,
    );
    expect((await envelope(unconfirmed)).code).toBe("CONFIRMATION_REQUIRED");

    const confirmed = await handleOperationRequest(
      request("/projects/analytics/things/old?confirm=true", init),
      segments,
      operations,
    );
    expect(await confirmed.json()).toEqual({ revoked: "old" });
  });

  it("authenticates a bearer request without its cookie", async () => {
    await handleOperationRequest(
      request("/projects/analytics/things/remove", {
        method: "POST",
        headers: { authorization: "Bearer not-a-session", cookie: "session=browser" },
        body: '{"confirm":true}',
      }),
      ["projects", "analytics", "things", "remove"],
      operations,
    );

    const [seen] = mocks.getOrganizationRequestContext.mock.calls[0] as [Request];
    expect(seen.headers.get("authorization")).toBe("Bearer not-a-session");
    expect(seen.headers.has("cookie")).toBe(false);
  });

  it("refuses a project that isn't in the organisation", async () => {
    const init = {
      method: "POST",
      headers: { authorization: "Bearer t" },
      body: '{"confirm":true}',
    };
    const segments = ["projects", "missing", "things", "remove"];

    mocks.resolveProjectTarget.mockResolvedValueOnce({ status: "not-found" });
    const missing = await handleOperationRequest(request("/x", init), segments, operations);
    expect((await envelope(missing)).code).toBe("PROJECT_NOT_FOUND");
  });
});

describe("management tokens on /v1", () => {
  const token = `hqmt_v1_${"a".repeat(43)}`;
  const bearer = (init: RequestInit = {}) => ({
    ...init,
    headers: { authorization: `Bearer ${token}`, cookie: "session=browser" },
  });
  const authenticated = (overrides: Record<string, unknown> = {}) => ({
    tokenId: "token-id",
    userId: "token-user",
    organizationId: "token-organization",
    organizationSlug: "token-org",
    role: "member",
    projectId: null,
    capabilities: null,
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(false);
    mocks.authenticateManagementToken.mockResolvedValue(authenticated());
    mocks.resolveProjectTarget.mockResolvedValue({
      status: "found",
      target: { project: { id: "project-a", slug: "analytics" } },
    });
  });

  const removeThing = (init: RequestInit = {}) =>
    handleOperationRequest(
      request("/projects/analytics/things/remove", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
        ...bearer(init),
      }),
      ["projects", "analytics", "things", "remove"],
      operations,
    );

  it("acts as the token's user in the token's organisation, never the session's", async () => {
    const response = await removeThing();

    expect(await response.json()).toEqual({ removed: "analytics" });
    expect(mocks.authenticateManagementToken).toHaveBeenCalledWith(token);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
    expect(mocks.resolveProjectTarget).toHaveBeenCalledWith("token-organization", "analytics");
  });

  it("refuses an unknown, revoked or expired token without falling back to the cookie", async () => {
    mocks.authenticateManagementToken.mockResolvedValue(null);

    const response = await handleOperationRequest(
      request("/things", bearer()),
      ["things"],
      operations,
    );

    expect(response.status).toBe(401);
    expect((await envelope(response)).code).toBe("UNAUTHENTICATED");
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("uses the live role: a demoted member's token loses what the role lost", async () => {
    mocks.authenticateManagementToken.mockResolvedValue(authenticated({ role: "analyst" }));

    const response = await removeThing();

    expect(response.status).toBe(403);
    expect((await envelope(response)).code).toBe("FORBIDDEN");
  });

  it("applies the token's cap below the role", async () => {
    mocks.authenticateManagementToken.mockResolvedValue(
      authenticated({ capabilities: ["workspace:view"] }),
    );

    const refused = await removeThing();
    expect(refused.status).toBe(403);
    expect((await envelope(refused)).message).toMatch(/token isn't allowed/);

    const allowed = await handleOperationRequest(
      request("/things", bearer()),
      ["things"],
      operations,
    );
    expect(allowed.status).toBe(200);
  });

  it("keeps a project-limited token to its project", async () => {
    mocks.authenticateManagementToken.mockResolvedValue(authenticated({ projectId: "project-b" }));

    const otherProject = await removeThing();
    expect(otherProject.status).toBe(404);
    expect((await envelope(otherProject)).code).toBe("PROJECT_NOT_FOUND");

    const organisationChange = await handleOperationRequest(
      request("/things", bearer({ method: "POST", body: "{}" })),
      ["things"],
      operations,
    );
    expect(organisationChange.status).toBe(403);

    const organisationRead = await handleOperationRequest(
      request("/things", bearer()),
      ["things"],
      operations,
    );
    expect(organisationRead.status).toBe(200);
  });
});
