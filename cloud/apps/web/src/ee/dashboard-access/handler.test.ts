import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The groups API, licensed and not. What it does to who sees what is in the isolation suite. */

const mocks = vi.hoisted(() => ({
  role: "admin",
  createGroup: vi.fn(async (): Promise<unknown> => ({ id: "g1", name: "Finance" })),
  renameGroup: vi.fn(async (): Promise<unknown> => "renamed"),
  addGroupMember: vi.fn(async () => true),
  grantTag: vi.fn(async () => true),
  deleteGroup: vi.fn(async () => true),
  removeGroupMember: vi.fn(async () => true),
  revokeTagGrant: vi.fn(async () => true),
  unrestrictTag: vi.fn(async () => true),
}));
vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));
vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () => ({
    organization: { id: "org-1" },
    session: { user: { id: "user-1" } },
    membership: { role: mocks.role },
  }),
}));
vi.mock("./store", () => mocks);
vi.mock("@/lib/dashboards/group-store", () => mocks);
vi.mock("@/lib/dashboards/tag-store", () => mocks);

import { DELETE, POST, PUT } from "@/app/api/member-groups/[[...path]]/route";
import { DELETE as DELETE_TAG } from "@/app/api/dashboard-tags/[[...path]]/route";
import { signLicense } from "@/lib/entitlements/license.fixtures";

const ORIGIN = "http://localhost:3000";
const ACTOR = { organizationId: "org-1", userId: "user-1" };
const HANDLERS = { POST, PUT, DELETE };
function call(method: keyof typeof HANDLERS, path: string, body?: unknown, origin = ORIGIN) {
  return HANDLERS[method](
    new Request(`${ORIGIN}/api/member-groups/${path}`, {
      method,
      headers: { origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path: path ? path.split("/") : undefined }) },
  );
}
const GIVING = [
  ["POST", "", { name: "Finance" }, mocks.createGroup],
  ["PUT", "g1", { name: "Money" }, mocks.renameGroup],
  ["PUT", "g1/members/m1", undefined, mocks.addGroupMember],
  ["PUT", "g1/tags/t1", undefined, mocks.grantTag],
] as const;
const TAKING = [
  ["DELETE", "g1", mocks.deleteGroup],
  ["DELETE", "g1/members/m1", mocks.removeGroupMember],
  ["DELETE", "g1/tags/t1", mocks.revokeTagGrant],
] as const;
const DAY = 24 * 60 * 60 * 1000;
const licence = (daysLeft: number) =>
  vi.stubEnv(
    "HYPEQUERY_EE_LICENSE_KEY",
    signLicense({ expiresAt: new Date(Date.now() + daysLeft * DAY).toISOString() }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = "admin";
  // A self-hosted instance with no licence, unless a test adds one.
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
  vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", "");
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
});
afterEach(() => vi.unstubAllEnvs());

describe("giving access", () => {
  it.each([
    ["with a licence", 100],
    ["in the 14 days after it ends", -10],
  ])("works %s", async (_when, daysLeft) => {
    licence(daysLeft);
    for (const [method, path, body, store] of GIVING) {
      expect((await call(method, path, body)).ok, path).toBe(true);
      expect(store).toHaveBeenCalledTimes(1);
    }
    expect(mocks.createGroup).toHaveBeenCalledWith(ACTOR, "Finance");
    expect(mocks.addGroupMember).toHaveBeenCalledWith(ACTOR, "g1", "m1");
    expect(mocks.grantTag).toHaveBeenCalledWith(ACTOR, "t1", "g1");
  });

  it.each([
    ["with no licence", null],
    ["once a licence and its grace have ended", -20],
  ])("is refused %s", async (_when, daysLeft) => {
    if (daysLeft !== null) licence(daysLeft);
    for (const [method, path, body, store] of GIVING) {
      const response = await call(method, path, body);
      expect(response.status, path).toBe(402);
      expect(((await response.json()) as { error: string }).error).toContain(
        "Existing limits stay in force",
      );
      expect(store).not.toHaveBeenCalled();
    }
  });
});

describe("taking access away", () => {
  it.each([
    ["with no licence", null],
    ["with a licence", 100],
    ["once it has ended", -20],
  ])("works %s", async (_when, daysLeft) => {
    if (daysLeft !== null) licence(daysLeft);
    for (const [method, path, store] of TAKING) {
      expect((await call(method, path)).status, path).toBe(200);
      expect(store).toHaveBeenCalledTimes(1);
    }
    // And ending a limit on purpose, so nobody is stuck with one.
    const opened = await DELETE_TAG(
      new Request(`${ORIGIN}/api/dashboard-tags/t1/restriction`, {
        method: "DELETE",
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ path: ["t1", "restriction"] }) },
    );
    expect(opened.status).toBe(200);
    expect(mocks.unrestrictTag).toHaveBeenCalledWith(ACTOR, "t1");
  });
});

describe("who may ask", () => {
  it.each(["member", "analyst"])("refuses a %s, licence or not", async (role) => {
    mocks.role = role;
    for (const daysLeft of [null, 100]) {
      if (daysLeft !== null) licence(daysLeft);
      for (const [method, path, body] of GIVING)
        expect((await call(method, path, body)).status, path).toBe(403);
      for (const [method, path] of TAKING) expect((await call(method, path)).status).toBe(403);
    }
    for (const [, , , store] of GIVING) expect(store).not.toHaveBeenCalled();
    for (const [, , store] of TAKING) expect(store).not.toHaveBeenCalled();
  });

  it("refuses another origin", async () => {
    licence(100);
    expect((await call("POST", "", { name: "x" }, "https://evil.example")).status).toBe(403);
    expect((await call("DELETE", "g1", undefined, "https://evil.example")).status).toBe(403);
  });
});

describe("what it says", () => {
  beforeEach(() => licence(100));

  it("refuses bad and taken names", async () => {
    for (const name of ["", "   ", "x".repeat(61), "a\u200bb", 4])
      expect((await call("POST", "", { name })).status, String(name)).toBe(400);
    await call("POST", "", { name: "  Finance \n team " });
    expect(mocks.createGroup).toHaveBeenLastCalledWith(ACTOR, "Finance team");
    mocks.createGroup.mockResolvedValueOnce("taken");
    expect((await call("POST", "", { name: "Finance" })).status).toBe(409);
    mocks.renameGroup.mockResolvedValueOnce(null);
    expect((await call("PUT", "g1", { name: "Finance" })).status).toBe(404);
  });

  it("answers 404 for what isn't there", async () => {
    mocks.addGroupMember.mockResolvedValueOnce(false);
    mocks.deleteGroup.mockResolvedValueOnce(false);
    expect((await call("PUT", "g1/members/m9")).status).toBe(404);
    expect((await call("DELETE", "g9")).status).toBe(404);
    for (const path of ["g1/other/x", "g1/tags", "g1/tags/t1/x"]) {
      expect((await call("PUT", path, {})).status, path).toBe(404);
      expect((await call("DELETE", path)).status, path).toBe(404);
    }
    expect((await call("DELETE", "")).status).toBe(404);
  });
});
