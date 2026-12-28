import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  role: "analyst" as string | null,
  listTags: vi.fn(async () => [{ id: "t1", name: "Finance", restricted: false }]),
  createTag: vi.fn(async (): Promise<unknown> => ({ id: "t2", name: "Sales", restricted: false })),
  renameTag: vi.fn(async (): Promise<unknown> => "renamed"),
  deleteTag: vi.fn(async (): Promise<unknown> => "deleted"),
  unrestrictTag: vi.fn(async () => true),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () =>
    mocks.role
      ? {
          organization: { id: "org-1" },
          session: { user: { id: "user-1" } },
          membership: { role: mocks.role },
        }
      : null,
}));
vi.mock("./tag-store", () => mocks);

import { handleTagsRequest } from "./tag-handler";

const ORIGIN = "http://localhost:3000";
const call = (method: string, path: string[] = [], body?: unknown, headers = { origin: ORIGIN }) =>
  handleTagsRequest(
    new Request(`${ORIGIN}/api/dashboard-tags/${path.join("/")}`, {
      method,
      headers: headers as Record<string, string>,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    path,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
  mocks.role = "analyst";
});

describe("dashboard tags API", () => {
  it("lets every role that keeps dashboards list and make tags", async () => {
    expect(await (await call("GET")).json()).toMatchObject({ tags: [{ id: "t1" }] });
    const member = { organizationId: "org-1", userId: "user-1" };
    expect(mocks.listTags).toHaveBeenCalledWith(expect.objectContaining(member));
    expect((await call("POST", [], { name: " Sales " })).status).toBe(201);
    expect(mocks.createTag).toHaveBeenCalledWith(expect.objectContaining(member), "Sales");
    expect((await call("POST", [], { name: "x".repeat(41) })).status).toBe(400);
    mocks.createTag.mockResolvedValueOnce("taken");
    expect((await call("POST", [], { name: "Sales" })).status).toBe(409);
    mocks.createTag.mockResolvedValueOnce("full");
    expect((await call("POST", [], { name: "Sales" })).status).toBe(409);
  });

  it("keeps renaming, deleting and opening tags to Owners and Admins", async () => {
    const changes = [
      ["PUT", ["t1"], { name: "Money" }],
      ["DELETE", ["t1"], undefined],
      ["DELETE", ["t1", "restriction"], undefined],
    ] as const;
    for (const role of ["analyst", "member"]) {
      mocks.role = role;
      for (const [method, path, body] of changes)
        expect((await call(method, [...path], body)).status).toBe(403);
    }
    expect(mocks.renameTag).not.toHaveBeenCalled();
    expect(mocks.deleteTag).not.toHaveBeenCalled();
    expect(mocks.unrestrictTag).not.toHaveBeenCalled();
    for (const role of ["owner", "admin"]) {
      mocks.role = role;
      for (const [method, path, body] of changes)
        expect((await call(method, [...path], body)).status).toBe(200);
    }
  });

  it("explains why a limited tag can't be deleted", async () => {
    mocks.role = "admin";
    mocks.deleteTag.mockResolvedValueOnce("restricted");
    const response = await call("DELETE", ["t1"]);
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("Open it to everyone first");
    mocks.deleteTag.mockResolvedValueOnce(null);
    expect((await call("DELETE", ["t9"])).status).toBe(404);
  });

  it("refuses another origin, and anyone signed out", async () => {
    expect((await call("GET", [], undefined, { origin: "https://evil.example" })).status).toBe(403);
    mocks.role = null;
    expect((await call("GET")).status).toBe(401);
  });
});
