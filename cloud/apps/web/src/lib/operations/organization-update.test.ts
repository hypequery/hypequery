import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class APIError extends Error {
    constructor(
      readonly status: string,
      readonly body: { message: string; code?: string },
    ) {
      super(body.message);
    }
  }
  return {
    APIError,
    updateOrganization: vi.fn(),
    /** What each `select … limit` reads, in order: the organisation, then a slug's owner. */
    selects: [] as Record<string, unknown>[][],
    withAuditRequestActor: vi.fn((_actor: unknown, run: () => unknown) => run()),
    asActingMember: vi.fn((_member: unknown, run: () => unknown) => run()),
  };
});

vi.mock("@/auth", () => ({ auth: { api: { updateOrganization: mocks.updateOrganization } } }));
vi.mock("@/db/schema", () => ({
  organization: { id: "id", name: "name", slug: "slug" },
}));
vi.mock("drizzle-orm", () => ({ and: () => null, eq: () => null, ne: () => null }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => mocks.selects.shift() ?? [] }) }),
    }),
  },
}));
vi.mock("better-auth/api", () => ({ APIError: mocks.APIError }));
vi.mock("@/lib/audit/actor", () => ({ withAuditRequestActor: mocks.withAuditRequestActor }));
vi.mock("@/lib/organizations/acting-member", () => ({ asActingMember: mocks.asActingMember }));
vi.mock("@/lib/projects/project-target", () => ({ resolveProjectTarget: vi.fn() }));
vi.mock("@/lib/projects/provisioning", () => ({ provisionDeploymentTarget: vi.fn() }));

import { connectorTools } from "@/lib/connector/tools";
import type { OperationActor, OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { organizationUpdate } from "./members";
import { runOperation } from "./run";

const actor = (extra: Partial<OperationActor> = {}): OperationActor => ({
  userId: "user-id",
  organizationId: "org",
  organizationSlug: "acme",
  role: "admin",
  via: "management-token",
  managementToken: { id: "token-id", capabilities: null, projectId: null },
  ...extra,
});
const run = (raw: Record<string, unknown>, who = actor()) =>
  runOperation(organizationUpdate as OperationDefinition, who, raw, {
    requestId: "req_test",
    origin: "https://cloud.hypequery.com",
  });
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
}
const current = { id: "org", name: "Acme", slug: "acme" };

describe("organization.update", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selects = [];
    mocks.updateOrganization.mockImplementation(async ({ body }) => ({ ...current, ...body.data }));
  });

  it("renames through Better Auth as the member, in their own organisation, with the token in the audit", async () => {
    mocks.selects = [[current]];
    expect(await run({ name: "Acme Inc" })).toEqual({
      organization: { id: "org", name: "Acme Inc", slug: "acme" },
    });
    expect(mocks.updateOrganization).toHaveBeenCalledWith({
      headers: expect.any(Headers),
      body: { organizationId: "org", data: { name: "Acme Inc" } },
    });
    expect(mocks.asActingMember).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-id", organizationId: "org" }),
      expect.any(Function),
    );
    expect(mocks.withAuditRequestActor).toHaveBeenCalledWith(
      { userId: "user-id", via: "management-token", credentialId: "token-id" },
      expect.any(Function),
    );
  });

  it("asks before changing the slug, then refuses a taken one, then changes it", async () => {
    mocks.selects = [[current]];
    expect(await code(run({ slug: "acme-inc" }))).toBe("CONFIRMATION_REQUIRED");
    mocks.selects = [[current], [{ id: "other-org" }]];
    expect(await code(run({ slug: "globex", confirm: true }))).toBe("ORGANIZATION_SLUG_TAKEN");
    expect(mocks.updateOrganization).not.toHaveBeenCalled();
    mocks.selects = [[current], []];
    expect(await run({ slug: "acme-inc", confirm: true })).toEqual({
      organization: { id: "org", name: "Acme", slug: "acme-inc" },
    });
    expect(mocks.updateOrganization.mock.calls[0]![0].body.data).toEqual({ slug: "acme-inc" });
  });

  it("needs no confirmation when the slug stays the same, and changes nothing then", async () => {
    mocks.selects = [[current]];
    expect(await run({ slug: "acme", name: "Acme" })).toEqual({ organization: current });
    expect(mocks.updateOrganization).not.toHaveBeenCalled();
  });

  it("refuses roles without organization:manage, capped tokens, project-limited tokens and bad input", async () => {
    expect(await code(run({ name: "X Co" }, actor({ role: "member" })))).toBe("FORBIDDEN");
    expect(
      await code(
        run(
          { name: "X Co" },
          actor({
            managementToken: { id: "t", capabilities: ["credentials:manage"], projectId: null },
          }),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await code(
        run(
          { name: "X Co" },
          actor({ managementToken: { id: "t", capabilities: null, projectId: "project-1" } }),
        ),
      ),
    ).toBe("FORBIDDEN");
    expect(await code(run({}))).toBe("INVALID_INPUT");
    expect(await code(run({ slug: "Not A Slug", confirm: true }))).toBe("INVALID_INPUT");
    expect(await code(run({ name: "x" }))).toBe("INVALID_INPUT");
    expect(mocks.updateOrganization).not.toHaveBeenCalled();
  });

  it("answers ORGANIZATION_SLUG_TAKEN when another organisation takes the slug after the check", async () => {
    // The operation's own check found the slug free; Better Auth then refuses it.
    mocks.selects = [[current], []];
    mocks.updateOrganization.mockRejectedValue(
      new mocks.APIError("BAD_REQUEST", {
        code: "ORGANIZATION_SLUG_ALREADY_TAKEN",
        message: "Organization slug already taken",
      }),
    );
    expect(await code(run({ slug: "globex", confirm: true }))).toBe("ORGANIZATION_SLUG_TAKEN");
    // Any other bad request stays a correctable input error.
    mocks.selects = [[current], []];
    mocks.updateOrganization.mockRejectedValue(
      new mocks.APIError("BAD_REQUEST", { message: "Bad request" }),
    );
    expect(await code(run({ slug: "globex", confirm: true }))).toBe("INVALID_INPUT");
  });

  it("maps Better Auth's refusal to FORBIDDEN", async () => {
    mocks.selects = [[current]];
    mocks.updateOrganization.mockRejectedValue(
      new mocks.APIError("FORBIDDEN", {
        message: "You are not allowed to update this organization",
      }),
    );
    expect(await code(run({ name: "Acme Inc" }))).toBe("FORBIDDEN");
  });

  it("is a connector tool; like every write tool it carries destructiveHint, and only a slug change asks to confirm", () => {
    const [tool] = connectorTools([organizationUpdate as OperationDefinition]);
    expect(tool!.tool.name).toBe("organization_update");
    expect(tool!.tool.annotations?.destructiveHint).toBe(true);
    expect(JSON.stringify(tool!.tool.inputSchema)).toContain("confirm");
  });
});
