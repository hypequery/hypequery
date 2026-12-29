import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The dataset limits API, licensed and not. What a limit does is in the isolation suite. */

const mocks = vi.hoisted(() => ({
  role: "admin",
  createDatasetLimit: vi.fn(async (): Promise<unknown> => "limited"),
  grantDataset: vi.fn(async () => true),
  revokeDatasetGrant: vi.fn(async () => true),
  removeDatasetLimit: vi.fn(async () => true),
  live: vi.fn(),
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
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: async () => ({ project: { id: "p1" }, target: { project: "acme" } }),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.live,
}));
vi.mock("./store", () => mocks);
vi.mock("@/lib/dataset-access/limit-store", () => mocks);

import { DELETE, POST, PUT } from "@/app/api/dataset-limits/[[...path]]/route";
import { ORDERS, PAYROLL, release } from "@/lib/dataset-access/dataset-access.fixture";
import { signLicense } from "@/lib/entitlements/license.fixtures";

const ORIGIN = "http://localhost:3000";
const ACTOR = { organizationId: "org-1", userId: "user-1", projectId: "p1" };
const HANDLERS = { POST, PUT, DELETE };
const BODY = { projectId: "p1", dataset: "payroll", groupId: "g1" };
function call(method: keyof typeof HANDLERS, path: string, body?: unknown, origin = ORIGIN) {
  return HANDLERS[method](
    new Request(`${ORIGIN}/api/dataset-limits/${path}`, {
      method,
      headers: { origin, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ path: path ? path.split("/") : undefined }) },
  );
}
const DAY = 24 * 60 * 60 * 1000;
const licence = (daysLeft: number) =>
  vi.stubEnv(
    "HYPEQUERY_EE_LICENSE_KEY",
    signLicense({ expiresAt: new Date(Date.now() + daysLeft * DAY).toISOString() }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.role = "admin";
  mocks.live.mockResolvedValue({ deployment: release(PAYROLL, ORDERS) });
  vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
  vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", "");
  vi.stubEnv("BETTER_AUTH_URL", ORIGIN);
});
afterEach(() => vi.unstubAllEnvs());

describe("limiting a dataset, and opening it to a group", () => {
  it.each([
    ["with a licence", 100],
    ["in the 14 days after it ends", -10],
  ])("works %s", async (_when, daysLeft) => {
    licence(daysLeft);
    expect((await call("POST", "", BODY)).status).toBe(201);
    // It remembers the dataset's tables, and everything published beside it.
    expect(mocks.createDatasetLimit).toHaveBeenCalledWith(
      ACTOR,
      { name: "payroll", tables: ["hr.payroll"] },
      [
        { name: "payroll", tables: ["hr.payroll"] },
        { name: "orders", tables: ["sales.orders"] },
      ],
      "g1",
    );
    expect((await call("PUT", "l1/groups/g2")).status).toBe(200);
    expect(mocks.grantDataset).toHaveBeenCalledWith(ACTOR, "l1", "g2");
  });

  it.each([
    ["with no licence", null],
    ["once a licence and its grace have ended", -20],
  ])("is refused %s", async (_when, daysLeft) => {
    if (daysLeft !== null) licence(daysLeft);
    for (const response of [await call("POST", "", BODY), await call("PUT", "l1/groups/g2")]) {
      expect(response.status).toBe(402);
      expect(await response.text()).toContain("Existing limits stay in force");
    }
    expect(mocks.createDatasetLimit).not.toHaveBeenCalled();
    expect(mocks.grantDataset).not.toHaveBeenCalled();
  });

  it("refuses what isn't there, is already limited, or is in another project", async () => {
    licence(100);
    const status = async (body: unknown) => (await call("POST", "", body)).status;
    expect(await status({ ...BODY, dataset: "salaries" })).toBe(404);
    expect(await status({ ...BODY, projectId: "p2" })).toBe(409);
    expect(await status({ dataset: "payroll" })).toBe(400);
    expect(mocks.createDatasetLimit).not.toHaveBeenCalled();
    mocks.createDatasetLimit.mockResolvedValueOnce("exists");
    expect(await status(BODY)).toBe(409);
    mocks.createDatasetLimit.mockResolvedValueOnce("no-group");
    expect(await status(BODY)).toBe(404);
    mocks.live.mockResolvedValue(undefined);
    expect(await status(BODY)).toBe(404);
    for (const path of ["l1", "l1/other/g1", "l1/groups/g1/x"])
      expect((await call("PUT", path)).status, path).toBe(404);
  });
});

describe("taking access away, or ending a limit", () => {
  it.each([
    ["with no licence", null],
    ["with a licence", 100],
    ["once it has ended", -20],
  ])("works %s", async (_when, daysLeft) => {
    if (daysLeft !== null) licence(daysLeft);
    expect((await call("DELETE", "l1/groups/g1")).status).toBe(200);
    expect(mocks.revokeDatasetGrant).toHaveBeenCalledWith(ACTOR, "l1", "g1");
    expect((await call("DELETE", "l1")).status).toBe(200);
    expect(mocks.removeDatasetLimit).toHaveBeenCalledWith(ACTOR, "l1");
  });

  it("answers 404 for what isn't there", async () => {
    mocks.removeDatasetLimit.mockResolvedValueOnce(false);
    mocks.revokeDatasetGrant.mockResolvedValueOnce(false);
    for (const path of ["l9", "l1/groups/g9", "", "l1/groups", "l1/x/y"])
      expect((await call("DELETE", path)).status, path).toBe(404);
  });
});

it("is for Owners and Admins, from this app, licence or not", async () => {
  licence(100);
  const all = async (origin?: string) => [
    (await call("POST", "", BODY, origin)).status,
    (await call("PUT", "l1/groups/g2", undefined, origin)).status,
    (await call("DELETE", "l1", undefined, origin)).status,
    (await call("DELETE", "l1/groups/g1", undefined, origin)).status,
  ];
  for (const role of ["member", "analyst"]) {
    mocks.role = role;
    expect(await all(), role).toEqual([403, 403, 403, 403]);
  }
  mocks.role = "owner";
  expect(await all("https://evil.example")).toEqual([403, 403, 403, 403]);
});
